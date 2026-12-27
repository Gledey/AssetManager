import { useEffect, useState, type Dispatch, type SetStateAction } from "react";
import type { CoreHost } from "../../core/host";
import type { Row } from "./mapping";

export function useVersions<T extends Row>(host: CoreHost, paths: string[], setRows: Dispatch<SetStateAction<T[]>>,
  automatic: boolean, inLibrary = false) {
  const [detecting, setDetecting] = useState(!automatic);
  useEffect(() => {
    if (automatic) return;
    setDetecting(true);
    let cancelled = false;
    async function detect() {
      for (let i = 0; i < paths.length && !cancelled; i += 32) {
        const block = paths.slice(i, i + 32);
        const versions = await Promise.all(block.map(path => (inLibrary ? host.api.version([], path) : host.api.version([path])).catch(() => "")));
        if (cancelled) return;
        if (!versions.some(Boolean)) continue;
        setRows(old => {
          const next = [...old];
          versions.forEach((version, j) => {
            const row = old[i + j];
            if (version && row?.path === block[j] && !row.result) next[i + j] = { ...row, files: [{ ...row.files[0], version }] };
          });
          return next;
        });
      }
      if (!cancelled) setDetecting(false);
    }
    void detect();
    return () => { cancelled = true; };
  }, [paths, host.api, automatic, inLibrary, setRows]);

  return detecting;
}
