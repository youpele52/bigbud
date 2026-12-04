import { useEffect, useRef, useState } from "react";
import { useRouter } from "@tanstack/react-router";

export function trackNavigationRevision(
  revision: { current: number },
  subscribe: (listener: () => void) => () => void,
) {
  return subscribe(() => {
    revision.current += 1;
  });
}

export function useNavigationRevision() {
  const router = useRouter();
  const revision = useRef(0);
  const [, setRevision] = useState(0);
  useEffect(
    () =>
      trackNavigationRevision(revision, (listener) =>
        router.history.subscribe(() => {
          listener();
          setRevision(revision.current);
        }),
      ),
    [router],
  );
  return revision;
}
