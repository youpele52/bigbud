export async function waitFor(
  predicate: () => boolean | Promise<boolean>,
  // Only bounds a real failure: a project deletion alone takes about 2 s, longer on a busy machine.
  timeoutMs = 15_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  const poll = async (): Promise<void> => {
    if (await predicate()) return;
    if (Date.now() >= deadline) throw new Error("Timed out waiting for expectation.");
    await new Promise((resolve) => setTimeout(resolve, 10));
    return poll();
  };
  return poll();
}
