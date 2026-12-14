let current: Headers = new Headers();
export function setHarnessHeaders(h: Headers) {
  current = h;
}
export async function headers(): Promise<Headers> {
  return current;
}
