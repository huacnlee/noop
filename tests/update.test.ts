import { expect, test } from "nsh/test";
import { createUpdates, type FoundUpdate, type ShellUpdateState, type UpdateState } from "../src/state/update";

/** A phone that finds `found` and no OTA package. */
function phone(found: FoundUpdate, offerShell: boolean) {
  const states: UpdateState[] = [];
  const shells: (ShellUpdateState | null)[] = [];
  const updates = createUpdates({
    check: async () => found, download: async () => {}, install: async () => {},
    packages: { check: async () => null, download: async () => {}, restart: null },
  }, (state) => { states.push(state); }, { offerShell, onShell: (shell) => { shells.push(shell); } });
  return { updates, states, shells };
}
const FOUND: FoundUpdate = { version: "2.0.0", url: "https://example.com/release", canInstall: false };

test("a direct download on a phone links to the new version instead of calling itself the latest", async () => {
  const { updates, states, shells } = phone(FOUND, true);
  expect(await updates.checkNow()).toBe("shell");
  expect(states).toEqual([{ kind: "link", version: "2.0.0", url: FOUND.url }]);
  expect(shells).toEqual([]);
});

test("the App Store build for iOS leaves a new app to the store", async () => {
  const { updates, states, shells } = phone(FOUND, false);
  expect(await updates.checkNow()).toBe("latest");
  expect(states).toEqual([]);
  expect(shells).toEqual([]);
});
