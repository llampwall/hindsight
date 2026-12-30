# Releasing Hindsight

How a public release is made. One branch, one installer, one download.

| | |
|---|---|
| Branch | `main` |
| Remote | `origin` (`https://github.com/llampwall/hindsight`) |
| Exe | `dist\hindsight.exe` |
| Version | `MAJOR.MINOR.PATCH`, tag `vMAJOR.MINOR.PATCH`; candidates are `-rc.N` |
| Download | `https://github.com/llampwall/hindsight/releases/latest/download/hindsight-setup.exe` |
| Updates | installed copies update in place from the latest release's `hindsight.exe` asset |
| npx | `npx hindsight-app` (`packaging\npm`) downloads the latest release's `hindsight-setup.exe`, checks it against the asset's SHA-256 digest and runs it silently for the current user; a release without the setup asset falls back to its `hindsight.exe`. It needs no change per release; it breaks only if the asset is renamed |
| Who says go | Jordan, explicitly, for each tag, release and post. Merging finished work to `main` (and pushing it) needs no yes. |

The one rule: the download link to `hindsight-setup.exe` is the only thing a user ever clicks.
The app updates itself from the release's `hindsight.exe` asset
(`cmd/infinite-theater-3d/self_update_release.go`): it reads the latest release from GitHub's
API, takes that asset, checks the download against the SHA-256 GitHub publishes for it, swaps it
in and restarts. `hindsight.exe` stays a release asset for exactly that, and as the npx
launcher's fallback for releases without a setup asset. A release needs no update file, key or
manifest. Never add one.

## Steps

1. **Candidate.** From `main` at the commit to release:
   `tools\package.ps1 -Version <version>-rc.N` with no update channel variables set. Fixes land on
   `main` and a new candidate is cut until Jordan says go.
2. **Docs.** `docs/CHANGELOG.md` gets the version's section and `docs/KNOWN-ISSUES.md` is brought
   up to date, in the same commit range as the release.
3. **Package the signed release** from the same commit with no update channel variables set.
   Run `tools\package.ps1 -Version <version> -Installer -Sign -OutDir tmp\pkg-<version>`.
   This [signs and verifies](#windows-signing) the app, uninstaller and installer. If signing
   fails, fix the error and rerun with `-Sign` before publishing. Check that the build is clean.
   `hindsight.exe build-id --out <file>` must name the commit without `-dirty` (run it with
   `Start-Process -Wait`: the GUI exe prints nothing to an agent's shell).
4. **Tag** (after Jordan's go): `git tag v<version>`, `git push origin v<version>`.
5. **GitHub release** `v<version>`, titled `Hindsight <version>`, with three assets, each labeled
   (the label shows in place of the file name; `gh release upload` with `file#label`):
   - `hindsight-setup.exe#hindsight-setup.exe  (download this: the installer)`
   - `hindsight.exe#hindsight.exe  (the app on its own; installed copies update from this file)`
   - `hindsight-<version>-windows-amd64.zip#hindsight-<version>-windows-amd64.zip  (the same app plus its license files)`

   Nothing else: no `SHA256SUMS.txt` (GitHub shows each asset's SHA-256), no `channel.json`.
   The zip stays because it is where the license files of the bundled code ship.
   The notes open with a direct download heading,
   `## [⬇ Download Hindsight <version> (hindsight-setup.exe)](https://github.com/llampwall/hindsight/releases/download/v<version>/hindsight-setup.exe)`,
   and one line about running the signed installer (per user, no administrator needed)
   and getting updates from inside the app. Then a `---` line
   and the marker `<!-- app -->` (GitHub hides it):
   the app's update window shows only what follows the marker, so the download link and
   first-install help stay on the page (`web/src/screens/updateNotes.ts`, `inAppNotes`).
   Marking it the latest release is what publishes the update.
6. **Check.** `gh api repos/llampwall/hindsight/releases/latest` names the new tag and its
   `hindsight.exe` digest equals the local exe's SHA-256; open an older install and confirm it
   offers the update and installs it. Download `hindsight.exe` and `hindsight-setup.exe` from the
   release page and run `tools\sign.ps1 -VerifyOnly -Exe <file>` on each: both must name the signer
   of the release before ([If the signer changes](#if-the-signer-changes)).

## Windows signing

Only `-Sign` uses Azure Artifact Signing. Ordinary builds and candidates need no signing
tools or Azure login.

On a release machine, set up the following once.

1. Install the Windows SDK with x64 SignTool (10.0.22621 or newer), the x64 .NET 8 runtime
   and [Azure CLI](https://learn.microsoft.com/en-us/cli/azure/install-azure-cli-windows).
   The script also recognizes the portable CLI at `%LOCALAPPDATA%\Programs\AzureCLI\bin\az.cmd`.
2. Extract the full [Microsoft.ArtifactSigning.Client 1.0.146 package](https://www.nuget.org/packages/Microsoft.ArtifactSigning.Client/1.0.146)
   to `%LOCALAPPDATA%\Hindsight\Signing`. Keep `bin\x64\Azure.CodeSigning.Dlib.dll` and its
   dependencies together.
3. In that same `Signing` folder, create `metadata.json` using
   [Microsoft's SignTool instructions](https://learn.microsoft.com/en-us/azure/artifact-signing/how-to-signing-integrations).
   Set `Endpoint` to the account's regional URL, `CodeSigningAccountName` to the account name
   and `CertificateProfileName` to the Public Trust profile. Use `ExcludeCredentials` to leave
   only `AzureCliCredential` enabled. Keep the settings outside the checkout.
4. Run `az login` as a user with the **Artifact Signing Certificate Profile Signer** role
   on that profile. For the portable CLI use `& "$env:LOCALAPPDATA\Programs\AzureCLI\bin\az.cmd" login`.
   Repeat the login if the session expires. Run `tools\sign.ps1 -Check` to check the local
   tools, files and CLI sign-in.

Each signed build requests a SHA-256 timestamp and checks the Windows Authenticode
signature with `signtool verify /pa /tw`. A missing timestamp or failed verification stops
packaging. The last line names the signer and the certificate profile.
`SHA256SUMS.txt` covers the final signed files and zip.

### If the signer changes

A signed copy installs only an update by its own signer: the same validated name, or the same
certificate profile (`cmd/infinite-theater-3d/update_signer.go`). So:

- Never publish an unsigned release after a signed one. Signed copies refuse it.
- Do not delete and recreate the certificate profile: the new one has another id. If it must
  happen, keep the validated name exactly the same, and updates go on.
- A new validated name keeps updating while the profile stays the same.
- When both must change, first publish a release signed the old way whose check also accepts the
  new signer, and leave it as the latest long enough to be installed. A copy that skipped that
  release refuses later updates and has to be installed once by hand from the release page. Say so
  in the notes.

## Rules

- A release that should not reach installed copies yet is published as a pre-release: it does not
  become "latest", so no installed copy sees it.
- To pull a bad release: mark the previous good release as latest. Copies that already updated
  keep the previous exe beside the app as `hindsight.exe~`.
- 0.2.3 alone read a `channel.json` from the latest release; no later release carries one, so a
  0.2.3 copy updates by hand once. 0.2.0 to 0.2.2 can only open the release page.
- A build packaged with `IT3D_UPDATE_MANIFEST_URL` and `IT3D_UPDATE_PUBLIC_KEY` updates from that
  signed address instead. A signing key is never read, printed, copied or committed.
- The updater mechanics are in `docs/REFERENCE.md`, "Self-update".
