export function createNextTurnSelectionSequence() {
  let revision = 0;
  return {
    begin: () => ++revision,
    isCurrent: (request: number) => request === revision,
    invalidate: () => {
      revision += 1;
    },
  };
}
