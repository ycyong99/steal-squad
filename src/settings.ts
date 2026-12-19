// Player settings kept on this device (localStorage). No accounts, nothing sent to the server.

const REDUCED_DARKNESS_KEY = 'steal-squad:reduced-darkness';

function read(key: string): boolean {
  try {
    return localStorage.getItem(key) === '1';
  } catch {
    return false;
  }
}

function write(key: string, on: boolean): void {
  try {
    localStorage.setItem(key, on ? '1' : '0');
  } catch {
    /* private mode: setting lasts for this page only */
  }
}

export const settings = {
  /** Lights-out finale stays at about 40% brightness instead of near-black. */
  reducedDarkness: read(REDUCED_DARKNESS_KEY),
  setReducedDarkness(on: boolean): void {
    this.reducedDarkness = on;
    write(REDUCED_DARKNESS_KEY, on);
  },
};
