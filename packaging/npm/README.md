# hindsight-app

Starts [Hindsight](https://github.com/llampwall/hindsight) from a terminal:

```
npx hindsight-app
```

Hindsight runs on Windows x64 only. The package holds no program of its own. On the first
run it reads the latest release of `llampwall/hindsight` on GitHub. When the release carries
the `hindsight-setup.exe` asset it downloads that, checks the file's SHA-256 against the
digest GitHub publishes for the asset, and runs the installer silently
(`/VERYSILENT /SUPPRESSMSGBOXES /NORESTART /CURRENTUSER`), which installs Hindsight for the
current user. An older release without the setup asset falls back to downloading
`hindsight.exe` directly. If a hash is missing or does not match, the download is deleted
and nothing runs.

The app is installed in `%LOCALAPPDATA%\Programs\Hindsight` (set `HINDSIGHT_HOME` to use
another folder). Later runs start that copy, which updates itself, so the launcher does not
download again unless you pass `--reinstall`.

Options:

- `--no-launch`: install and verify only, then print the exe's path
- `--reinstall`: install the latest release again over the installed copy
- `--version`: print the launcher's version
- `--help`: print the help

See [Checking a download](https://github.com/llampwall/hindsight#checking-a-download)
to verify the Windows signature and SHA-256 of a release.

Requires Node.js 18 or later. License: AGPL-3.0-only.
