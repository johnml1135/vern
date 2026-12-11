# Vern extension API (for other extensions)

`johnml1135.vern` returns its API from `activate()`. Another extension lists vern in `extensionDependencies` and reads it with `vscode.extensions.getExtension("johnml1135.vern")?.activate()`. Only the members below are for other extensions; the rest of `VernApi` in `packages/vscode/src/extension.ts` is for Vern's own tests and can change without notice.

| Member | Meaning |
|---|---|
| `apiVersion: 1` | Shape version. Check it before using a member added later; an older vern has no `apiVersion` or a smaller one. |
| `getPanGloss(): Promise<{ path, version, source }>` | The PanGloss that vern runs. |
| `onDidChangePanGloss: Event<void>` | Fires when `vern.pangloss.path` changes or a new resolution replaces the path. Call `getPanGloss()` again. |

Members of VernApi not listed here (for example outputTrace, rpcCalls, engineState, settingsHandled) are test hooks, not part of the contract, and may change without an apiVersion bump.

## `getPanGloss()`

- `path`: the executable.
- `version`: what the binary prints for `pangloss --version` (`0.39.29`), not the pin's tag (`v0.39.29`). A `vern.pangloss.path` override is checked the same way, so compare `version` with the version you expect.
- `source`: `override` (`vern.pangloss.path`), `bundled` (in the vsix), `cached` or `downloaded` (globalStorage).

The promise resolves after any first-use download. Callers, and vern's own engine, share one resolution, so a download in progress is joined, not started again. It rejects with an `Error` that has a stable `reason` and a message you can show: `unsupported` (no build for this platform), `download`, `hash-mismatch` (the download does not match the pin; nothing is installed), `write`, `version-unreadable` (the binary did not run or did not print `pangloss <version>`), or `cancelled` (the user dismissed the progress notification).

```ts
const vern = await vscode.extensions.getExtension<VernApi>("johnml1135.vern")?.activate();
if (!vern || vern.apiVersion < 1) throw new Error("Update the Vern extension.");

try {
  const { path, version } = await vern.getPanGloss();
  if (version !== MY_PINNED_PANGLOSS) {
    throw new Error(`Vern runs PanGloss ${version}; this extension needs ${MY_PINNED_PANGLOSS}.`);
  }
  startWith(path);
} catch (e) {
  const reason = (e as { reason?: string }).reason; // "download", "cancelled", ...
  vscode.window.showErrorMessage(`PanGloss is not available (${reason ?? "unknown"}): ${(e as Error).message}`);
}
vern.onDidChangePanGloss(() => restartWith(vern.getPanGloss()));
```

`VernApi` is exported as a type from the extension's `src/extension.ts`; copy the three members you use rather than importing it.
