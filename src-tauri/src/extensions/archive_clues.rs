//! Read-only previews. Never extract an archive into the library or a temporary directory.
use std::{
    fs::File,
    io::{BufReader, Read},
    path::Path,
};

#[derive(Default)]
pub(super) struct Hints {
    pub members: Vec<String>,
    pub names: Vec<String>,
    pub documents: Vec<(String, Vec<u8>)>,
}

fn document(name: &str) -> bool {
    let n = name.to_lowercase();
    (n.starts_with("readme") || n.contains("説明") || n.contains("说明"))
        && (n.ends_with(".txt") || n.ends_with(".md"))
}

fn name_hint(c: &mut Hints, path: &str) {
    if c.members.len() < 64
        && path.len() <= 512
        && !path.ends_with('/')
        && !path.starts_with(['/', '\\'])
        && !path.contains(':')
        && !path.split(['/', '\\']).any(|part| part == "..")
        && !path.chars().any(char::is_control)
    {
        c.members.push(path.to_owned());
    }
    let leaf = path.rsplit(['/', '\\']).next().unwrap_or("").trim();
    let ext = leaf.rsplit('.').next().unwrap_or("").to_lowercase();
    if matches!(
        ext.as_str(),
        "unitypackage" | "prefab" | "unity" | "fbx" | "vrm" | "blend"
    ) && leaf.len() <= 256
        && c.names.len() < 32
        && !c.names.iter().any(|s| s == leaf)
    {
        c.names.push(leaf.into());
    }
}

// Unity exports a gzip tar with <guid>/pathname and <guid>/asset in either order.
// Stop at 16 MiB of expanded data even for multi-gigabyte packages.
fn unity(
    file: File,
    c: &mut Hints,
    active: &dyn Fn() -> bool,
    candidate: fn(&[u8]) -> bool,
) -> std::io::Result<()> {
    use std::collections::BTreeMap;
    let mut input =
        BufReader::new(flate2::read::GzDecoder::new(file.take(16 << 20)).take(16 << 20));
    let mut names = BTreeMap::new();
    let mut assets = BTreeMap::new();
    let mut budget = 512 * 1024;
    for _ in 0..1024 {
        if !active() {
            break;
        }
        let mut header = [0u8; 512];
        if input.read_exact(&mut header).is_err() || header[0] == 0 {
            break;
        }
        let octal = |s: &[u8]| {
            usize::from_str_radix(std::str::from_utf8(s).ok()?.trim_matches([' ', '\0']), 8).ok()
        };
        let Some(size) = octal(&header[124..136]) else {
            break;
        };
        let sum = header
            .iter()
            .enumerate()
            .map(|(i, b)| {
                if (148..156).contains(&i) {
                    32
                } else {
                    *b as usize
                }
            })
            .sum();
        if octal(&header[148..156]) != Some(sum) || size > 16 << 20 {
            break;
        }
        let path = String::from_utf8_lossy(&header[..100]);
        let path = path
            .split('\0')
            .next()
            .unwrap_or("")
            .trim_start_matches("./");
        let (guid, kind) = path.split_once('/').unwrap_or_default();
        let regular = matches!(header[156], 0 | b'0')
            && guid.len() == 32
            && guid.bytes().all(|b| b.is_ascii_hexdigit());
        let mut skip = size.next_multiple_of(512);
        if regular
            && ((kind == "pathname" && size <= 1024)
                || (kind == "asset" && size <= 65536 && size <= budget))
        {
            let mut data = vec![0; size];
            if input.read_exact(&mut data).is_err() {
                break;
            }
            skip -= size;
            if kind == "pathname" {
                let path = String::from_utf8_lossy(&data);
                let leaf = path
                    .trim_matches(['\0', '\n', '\r'])
                    .rsplit('/')
                    .next()
                    .unwrap_or("");
                name_hint(c, path.trim_matches(['\0', '\n', '\r']));
                if document(leaf) {
                    names.insert(guid.to_owned(), leaf.to_owned());
                }
            } else if candidate(&data) {
                budget -= size;
                assets.insert(guid.to_owned(), data);
            }
        }
        if std::io::copy(&mut input.by_ref().take(skip as u64), &mut std::io::sink())?
            != skip as u64
        {
            break;
        }
    }
    for (key, name) in names.into_iter().take(4) {
        if let Some(data) = assets.remove(&key) {
            c.documents.push((name, data));
        }
    }
    Ok(())
}

// Windows ships bsdtar. Use a fixed executable, no shell, stdin prompts or disk extraction.
#[cfg(windows)]
fn stream(path: &Path, entry: Option<&str>, active: &dyn Fn() -> bool) -> Option<Vec<u8>> {
    if !active() {
        return None;
    }
    use std::{
        os::windows::process::CommandExt,
        process::{Command, Stdio},
        time::{Duration, Instant},
    };
    let exe = std::env::var_os("SystemRoot")
        .map(std::path::PathBuf::from)?
        .join("System32/tar.exe");
    let mut cmd = Command::new(exe);
    cmd.creation_flags(0x08000000)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    cmd.arg(if entry.is_some() { "-xOf" } else { "-tf" })
        .arg(path);
    if let Some(n) = entry {
        cmd.arg("--").arg(n);
    }
    let mut child = cmd.spawn().ok()?;
    let pipe = child.stdout.take()?;
    let cap = if entry.is_some() { 65536 } else { 262144 };
    let reader = std::thread::spawn(move || {
        let mut data = Vec::new();
        pipe.take(cap + 1).read_to_end(&mut data).ok()?;
        (data.len() <= cap as usize).then_some(data)
    });
    let start = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                return status
                    .success()
                    .then(|| reader.join().ok().flatten())
                    .flatten()
            }
            Ok(None) if active() && start.elapsed() < Duration::from_secs(2) => {
                std::thread::sleep(Duration::from_millis(10))
            }
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    }
}

// Bound total reads including the central directory, local headers and compressed data.
struct LimitedZip {
    file: File,
    remaining: usize,
}

impl Read for LimitedZip {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        if self.remaining == 0 {
            return Err(std::io::Error::other("ZIP read limit"));
        }
        let max = self.remaining.min(buf.len());
        let n = self.file.read(&mut buf[..max])?;
        self.remaining -= n;
        Ok(n)
    }
}
impl std::io::Seek for LimitedZip {
    fn seek(&mut self, pos: std::io::SeekFrom) -> std::io::Result<u64> {
        std::io::Seek::seek(&mut self.file, pos)
    }
}

fn inspect_zip(file: File, c: &mut Hints, active: &dyn Fn() -> bool) {
    let Ok(mut archive) = zip::ZipArchive::new(LimitedZip {
        file,
        remaining: 2 << 20,
    }) else {
        return;
    };
    let mut docs = 3;
    for i in 0..archive.len().min(1024) {
        if !active() {
            break;
        }
        let Ok(entry) = archive.by_index_raw(i) else {
            continue;
        };
        let name = entry.name();
        if !entry.is_file()
            || entry.encrypted()
            || entry.enclosed_name().is_none()
            || name.len() > 512
            || name.contains([':', '\u{fffd}'])
            || name.chars().any(char::is_control)
            || name
                .split(['/', '\\'])
                .any(|part| part == ".." || part == "__MACOSX")
        {
            continue;
        }
        name_hint(c, name);
        let leaf = name.rsplit(['/', '\\']).next().unwrap_or("");
        if docs > 0 && document(leaf) && entry.size() <= 65536 && entry.compressed_size() <= 131072
        {
            docs -= 1;
            let leaf = leaf.to_owned();
            drop(entry);
            if let Ok(doc) = archive.by_index(i) {
                let mut data = Vec::new();
                if doc.take(65537).read_to_end(&mut data).is_ok() && data.len() <= 65536 {
                    c.documents.push((leaf, data));
                }
            }
        }
    }
}

pub(super) fn inspect(
    path: &Path,
    c: &mut Hints,
    active: &dyn Fn() -> bool,
    candidate: fn(&[u8]) -> bool,
) {
    use std::io::{Seek, SeekFrom};
    let Ok(mut file) = File::open(path) else {
        return;
    };
    let mut header = [0; 6];
    if file.read_exact(&mut header).is_err() {
        return;
    }
    if header.starts_with(&[31, 139])
        && path
            .extension()
            .is_some_and(|e| e.eq_ignore_ascii_case("unitypackage"))
    {
        if file.seek(SeekFrom::Start(0)).is_ok() {
            let _ = unity(file, c, active, candidate);
        }
        return;
    }
    if header.starts_with(b"PK\x03\x04") {
        inspect_zip(file, c, active);
        return;
    }
    #[cfg(windows)]
    if header.starts_with(b"Rar!\x1a\x07") || header == *b"7z\xbc\xaf\x27\x1c" {
        let Some(list) = stream(path, None, active) else {
            return;
        };
        let mut remaining = 3;
        for n in String::from_utf8_lossy(&list).lines().take(1024) {
            if n.len() > 512
                || n.starts_with(['/', '-'])
                || n.contains(['\\', ':', '*', '?', '[', ']', '\u{fffd}'])
                || n.split('/').any(|p| p == ".." || p == "__MACOSX")
                || n.chars().any(char::is_control)
            {
                continue;
            }
            name_hint(c, n);
            let leaf = n.rsplit('/').next().unwrap_or("");
            if remaining > 0 && document(leaf) {
                remaining -= 1;
                if let Some(bytes) = stream(path, Some(n), active) {
                    c.documents.push((leaf.to_owned(), bytes));
                }
            }
        }
    }
}

#[cfg(all(test, windows))]
#[test]
fn read_zip_and_unity_without_extracting() {
    use std::{fs, process::Command};
    let temp = tempfile::tempdir().unwrap();
    let dir = temp.path();
    let guid = "0123456789abcdef0123456789abcdef";
    let page = "商品ページ https://booth.pm/items/123456";
    fs::create_dir(dir.join(guid)).unwrap();
    fs::write(dir.join(guid).join("asset"), page).unwrap();
    fs::write(dir.join(guid).join("pathname"), "Assets/Dress/README.txt").unwrap();
    fs::write(dir.join("README.txt"), page).unwrap();
    fs::write(dir.join("BlueDress.prefab"), "").unwrap();
    for (name, flags, files) in [
        ("sample.zip", "-acf", vec!["README.txt", "BlueDress.prefab"]),
        ("sample.unitypackage", "-czf", vec![guid]),
    ] {
        assert!(Command::new("tar.exe")
            .current_dir(dir)
            .arg(flags)
            .arg(name)
            .args(files)
            .status()
            .unwrap()
            .success());
        let mut c = Hints::default();
        inspect(&dir.join(name), &mut c, &|| true, |_| true);
        assert_eq!(
            c.documents,
            [("README.txt".to_owned(), page.as_bytes().to_vec())],
            "{name}"
        );
        if name.ends_with(".zip") {
            assert_eq!(c.names, ["BlueDress.prefab"]);
            assert!(c.members.contains(&"BlueDress.prefab".to_owned()));
        }
    }
}

#[cfg(test)]
#[test]
fn zip_names_are_data_even_with_brackets_and_unicode() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("服装 しなの.zip");
    let mut zip = zip::ZipWriter::new(File::create(&path).unwrap());
    for member in ["[服装]/Shinano.unitypackage", "../Maya.fbx"] {
        zip.start_file(member, zip::write::SimpleFileOptions::default())
            .unwrap();
    }
    zip.finish().unwrap();
    let mut hints = Hints::default();
    inspect(&path, &mut hints, &|| true, |_| true);
    assert_eq!(hints.members, ["[服装]/Shinano.unitypackage"]);
    assert_eq!(std::fs::read_dir(temp.path()).unwrap().count(), 1);
}
