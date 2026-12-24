; installer.iss — the Windows installer for Hindsight (Inno Setup 6).
;
; Compiled by tools\package.ps1 -Installer. Required defines:
;
;   /DVersion=<version>      the release version (the AppVersion)
;   /DPackageDir=<folder>    the release folder to install (the exe, LICENSE,
;                            NOTICE.md, README.md, tools, third_party)
;
; Optional defines, each defaulting to the default build's value (package.ps1 passes
; them for a variant build, a second packaged build of the app that runs beside the
; default one):
;
;   /DAppId=<guid>           the installer's identity (a GUID without braces). Updates
;                            and the Installed-apps entry key off it.
;   /DAppName=<name>         the app's displayed name (default Hindsight): the install
;                            folder, the Start menu and desktop icons, the form captions.
;   /DExeName=<name.exe>     the packaged exe's file name (default hindsight.exe).
;   /DSetupName=<name>       the output's base name (default hindsight-setup): the
;                            default build's output keeps the fixed name
;                            hindsight-setup.exe the release's stable download link
;                            https://github.com/llampwall/hindsight/releases/latest/download/hindsight-setup.exe
;                            serves; another build's output is <name>-setup.exe.
;   /DVariantSuffix=<suffix> "-<id>" for a variant build, empty for the default one.
;                            It names the app's per-build items in its data root
;                            (data\logs<suffix>, data\server.lock<suffix>,
;                            data\server.addr<suffix>, webview2<suffix>\ —
;                            cmd\infinite-theater-3d\variant.go). Everything else under
;                            data\ (the films, the sign-in, the caches, ...) and
;                            window.json are shared by every build on the PC.
;
; The install is per-user only (PrivilegesRequired=lowest, no elevation choice): an
; all-users install into Program Files would break the app's self-update, which swaps
; the exe in place. It installs into {localappdata}\Programs\<AppName> (an upgrade keeps
; the folder of the earlier install; Programs\Installation 08 is the folder of installs
; made before the rename). CloseApplications=yes closes a running installed copy through
; the Restart Manager, on install and on uninstall.
;
; On install, the copies the old npx launcher (packaging\npm) left in
; %LOCALAPPDATA%\infinite-theater-3d\bin are removed ([InstallDelete] below), and that
; folder is removed when it ends up empty ([Code] CurStepChanged). Both steps are for
; the default build only: a variant never installs there, so it leaves the folder alone.
;
; On uninstall, besides the installed files, the app's per-user root
; %LOCALAPPDATA%\infinite-theater-3d is cleaned: the same folder the Go app reads with
; os.Getenv("LOCALAPPDATA") (cmd/infinite-theater-3d/datadir.go). The root is never
; deleted recursively: [Code] deletes only the named items, then removes data\ and the
; root themselves only while they are empty. Signing keys and other private files a
; developer machine keeps in the root are never touched, and a locked file never aborts
; the uninstall. The self-update's leftover copies inside {app} (<exe>~ and <exe>.new)
; go with [UninstallDelete].
;
; What the uninstall removes depends on whether another build of the app is on the PC:
;
;   - Another build is present (data\ holds a logs folder that is not this build's own:
;     every build keeps its logs in data\logs<suffix>, so a logs folder names a build
;     that is still installed): the films, the sign-in and the app settings stay, since
;     the other build still uses them. This build removes only its own items —
;     data\logs<suffix>, data\server.lock<suffix>, data\server.addr<suffix> — and its
;     own browser profile webview2<suffix>\ (a silent uninstall keeps that too). One
;     message says the shared items stay; there is nothing to ask.
;   - No other build (the default case, and any build uninstalled alone): today's
;     behavior. One form asks the two things worth asking: keep the downloaded films
;     (data\matches), and keep the Xbox sign-in and app settings (data\auth,
;     webview2<suffix>\, window.json). Both are kept by default; a silent uninstall
;     keeps both without asking.
;
; Test seams, next to /DTestDataRoot (which fixes the root at a scratch folder so an
; install and uninstall can be walked through without touching the real app data):
; /DTestKeepFilms=0|1 and /DTestKeepSignIn=0|1 set the two keep-answers instead of
; True when the uninstall is silent, so the not-kept branches can be walked on a
; scratch root. Release builds never define any of the three.

#ifndef AppId
  #define AppId "9B6C1F2E-4D7A-4E3B-9C58-2A0D6E7F4C11"
#endif
#ifndef AppName
  #define AppName "Hindsight"
#endif
#ifndef ExeName
  #define ExeName "hindsight.exe"
#endif
#ifndef SetupName
  #define SetupName "hindsight-setup"
#endif
#ifndef VariantSuffix
  #define VariantSuffix ""
#endif

#define MyAppPublisher "llampwall"
#define MyAppURL "https://github.com/llampwall/hindsight"
; Fixed for all versions of one installer: updates are detected by this id, not by the
; folder name. Two builds installed side by side get different ids (package.ps1 passes
; its own /DAppId), so each keeps its own Installed-apps entry.
#define MyAppId "{{" + AppId + "}"

[Setup]
#ifdef SignBuild
; ISCC calls the same signer for Setup and the uninstaller it embeds.
SignTool=HindsightSign
SignedUninstaller=yes
#endif
AppId={#MyAppId}
AppName={#AppName}
AppVersion={#Version}
AppPublisher={#MyAppPublisher}
AppPublisherURL={#MyAppURL}
AppSupportURL={#MyAppURL}
AppUpdatesURL={#MyAppURL}
DefaultDirName={localappdata}\Programs\{#AppName}
DefaultGroupName={#AppName}
DisableProgramGroupPage=yes
LicenseFile={#PackageDir}\LICENSE
PrivilegesRequired=lowest
OutputDir=..\dist
OutputBaseFilename={#SetupName}
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
UninstallDisplayIcon={app}\{#ExeName}
CloseApplications=yes

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"; Flags: unchecked

[InstallDelete]
; The exe was infinite-theater-3d.exe, then installation-08.exe, before the renames; an upgrade
; removes them, and the Installation 08 shortcuts that pointed at the second.
Type: files; Name: "{app}\infinite-theater-3d.exe"
Type: files; Name: "{app}\installation-08.exe"
Type: files; Name: "{group}\Installation 08.lnk"
Type: files; Name: "{group}\Uninstall Installation 08.lnk"
Type: files; Name: "{autodesktop}\Installation 08.lnk"
; The npx launcher (packaging\npm) installed the exe in a bin folder beside the app's data
; folder; this install replaces those copies (the folder itself goes with [Code] below).
; Only the default build installs there; a variant build leaves the folder alone.
#if VariantSuffix == ""
Type: files; Name: "{localappdata}\infinite-theater-3d\bin\hindsight.exe"
Type: files; Name: "{localappdata}\infinite-theater-3d\bin\hindsight.exe~"
Type: files; Name: "{localappdata}\infinite-theater-3d\bin\hindsight.exe.new"
#endif

[Files]
Source: "{#PackageDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{group}\{#AppName}"; Filename: "{app}\{#ExeName}"
Name: "{group}\{cm:UninstallProgram,{#AppName}}"; Filename: "{app}\unins000.exe"
Name: "{autodesktop}\{#AppName}"; Filename: "{app}\{#ExeName}"; Tasks: desktopicon

[UninstallDelete]
; The self-update keeps the exe it replaced as <exe>~ and stages downloads as
; <exe>.new beside it; both go when the app is uninstalled.
Type: files; Name: "{app}\{#ExeName}~"
Type: files; Name: "{app}\{#ExeName}.new"

[Run]
Filename: "{app}\{#ExeName}"; Description: "{cm:LaunchProgram,{#StringChange(AppName, '&', '&&')}}"; Flags: nowait postinstall skipifsilent

[Code]
// This build's identity: the displayed name, and the per-build suffix
// ("-" + the variant's id, "" for the default build).
const
  AppNameS = '{#AppName}';
  VariantSuffixS = '{#VariantSuffix}';

// The two answers the uninstall form collects. Both start out kept; a silent uninstall
// keeps both without showing the form.
var
  KeepFilms: Boolean;
  KeepSignIn: Boolean;
  // Whether another build of the app is on the PC, decided at usUninstall (before any
  // file goes) and acted on at usPostUninstall. See CleanAppDataRoot.
  OtherBuildPresent: Boolean;

// The app's per-user root: the same folder the Go app reads
// (os.Getenv("LOCALAPPDATA"), cmd/infinite-theater-3d/datadir.go). Read from the
// environment rather than {localappdata} so it matches the app even when LOCALAPPDATA
// points somewhere else.
// A test compile (/DTestDataRoot=<scratch folder>) fixes the root there instead, so an
// install and uninstall can be walked through without touching the real app data; release
// builds never define it.
function AppDataRoot: string;
begin
#ifdef TestDataRoot
  Result := '{#TestDataRoot}';
#else
  if GetEnv('LOCALAPPDATA') = '' then
    Result := ''
  else
    Result := GetEnv('LOCALAPPDATA') + '\infinite-theater-3d';
#endif
end;

// On install: [InstallDelete] removed the old npx launcher's exe copies from the bin
// folder; remove the folder itself, and only when it ended up empty. Only the default
// build installs there, so a variant build never touches the folder.
procedure CurStepChanged(CurStep: TSetupStep);
begin
#if VariantSuffix == ""
  if (CurStep = ssPostInstall) and (AppDataRoot <> '') then
    RemoveDir(AppDataRoot + '\bin');
#endif
end;

// Deletes one child of dataDir: a directory as a tree, anything else as a file.
procedure DeleteDataChild(dataDir, name: string);
var
  path: string;
begin
  path := dataDir + '\' + name;
  if DirExists(path) then
    DelTree(path, True, True, True)
  else
    DeleteFile(path);
end;

// Whether another build of the app is on the PC. Each build keeps its logs in
// data\logs<suffix> (its own suffix: cmd\infinite-theater-3d\variant.go), and every
// uninstall removes its own logs folder, so a logs folder under data\ that is not this
// build's names a build that is still installed.
function OtherBuildInRoot: Boolean;
var
  root, dataDir: string;
  findRec: TFindRec;
  entry: string;
begin
  Result := False;
  root := AppDataRoot;
  if root = '' then
    Exit;
  dataDir := root + '\data';
  if not DirExists(dataDir) then
    Exit;
  if FindFirst(dataDir + '\*', findRec) then begin
    try
      repeat
        entry := findRec.Name;
        if ((entry = 'logs') or (Copy(entry, 1, 5) = 'logs-')) and
           (entry <> 'logs' + VariantSuffixS) then begin
          Result := True;
          Break;
        end;
      until not FindNext(findRec);
    finally
      FindClose(findRec);
    end;
  end;
end;

// The test seams (/DTestKeepFilms=0|1, /DTestKeepSignIn=0|1, next to /DTestDataRoot):
// a silent uninstall keeps both answers without asking; with the seams defined they set
// KeepFilms / KeepSignIn instead of True, so the not-kept branches can be walked
// silently on a scratch root. Release builds never define them.
procedure ApplySilentKeepSeams;
begin
#ifdef TestKeepFilms
  KeepFilms := {#TestKeepFilms} = 1;
#endif
#ifdef TestKeepSignIn
  KeepSignIn := {#TestKeepSignIn} = 1;
#endif
end;

// The uninstall form: one label, the two keep-choices (both checked), an OK button.
// Shown at usUninstall, before any file is removed, only when no other build is on the
// PC; the answers are kept in KeepFilms and KeepSignIn, which CleanAppDataRoot acts on
// at usPostUninstall. A silent uninstall shows nothing and keeps both. Closing the form
// without pressing OK keeps both too.
procedure AskUninstallChoices;
var
  Form: TSetupForm;
  InfoLabel: TNewStaticText;
  FilmsCheck, SignInCheck: TNewCheckBox;
  OKButton: TNewButton;
begin
  KeepFilms := True;
  KeepSignIn := True;
  if UninstallSilent then begin
    ApplySilentKeepSeams;
    Exit;
  end;
  Form := CreateCustomForm(ScaleX(400), ScaleY(190), False, True);
  try
    Form.Caption := 'Uninstall ' + AppNameS;
    InfoLabel := TNewStaticText.Create(Form);
    InfoLabel.AutoSize := False;
    InfoLabel.Left := ScaleX(14);
    InfoLabel.Top := ScaleY(14);
    InfoLabel.WordWrap := True;
    InfoLabel.Caption := AppNameS + ' is being removed. Maps, weapons and sounds built from your game are always deleted; your exports in Documents\Hindsight are never touched.';
    InfoLabel.Width := ScaleX(372);
    InfoLabel.Parent := Form;
    InfoLabel.AdjustHeight;
    FilmsCheck := TNewCheckBox.Create(Form);
    FilmsCheck.Top := InfoLabel.Top + InfoLabel.Height + ScaleY(14);
    FilmsCheck.Width := ScaleX(372);
    FilmsCheck.Height := ScaleY(17);
    FilmsCheck.Caption := 'Keep my downloaded films';
    FilmsCheck.Checked := True;
    FilmsCheck.Parent := Form;
    SignInCheck := TNewCheckBox.Create(Form);
    SignInCheck.Top := FilmsCheck.Top + FilmsCheck.Height + ScaleY(9);
    SignInCheck.Width := ScaleX(372);
    SignInCheck.Height := ScaleY(17);
    SignInCheck.Caption := 'Keep my Xbox sign-in and app settings';
    SignInCheck.Checked := True;
    SignInCheck.Parent := Form;
    OKButton := TNewButton.Create(Form);
    OKButton.Parent := Form;
    OKButton.Caption := 'OK';
    OKButton.Width := ScaleX(75);
    OKButton.Height := ScaleY(23);
    OKButton.Left := Form.ClientWidth - ScaleX(75 + 10);
    OKButton.Top := Form.ClientHeight - ScaleY(23 + 10);
    OKButton.ModalResult := mrOk;
    OKButton.Default := True;
    if Form.ShowModal() = mrOk then begin
      KeepFilms := FilmsCheck.Checked;
      KeepSignIn := SignInCheck.Checked;
    end;
  finally
    Form.Free();
  end;
end;

// On uninstall: clean the app's per-user root (see the header comment). Never recursive
// on the root itself: only the named items go, then data\ and the root are removed while
// empty. When another build is on the PC nothing shared goes (the form is not shown);
// this build's own items always go, and its browser profile goes unless the sign-in is
// kept. Otherwise what the form kept stays: data\matches with KeepFilms; data\auth,
// webview2<suffix>\ and window.json with KeepSignIn. Best effort: a locked file never
// aborts the uninstall, it just stays.
procedure CleanAppDataRoot;
var
  root, dataDir: string;
  findRec: TFindRec;
  entry: string;
begin
  root := AppDataRoot;
  if root = '' then
    Exit;
  dataDir := root + '\data';
  try
    if OtherBuildPresent then begin
      { Another build on this PC uses the same films, maps and sign-in, so they stay.
        This build's own items always go: its logs, server lock and address record.
        Its browser profile goes only when the sign-in is not kept. }
      DeleteDataChild(dataDir, 'logs' + VariantSuffixS);
      DeleteFile(dataDir + '\server.lock' + VariantSuffixS);
      DeleteFile(dataDir + '\server.addr' + VariantSuffixS);
      if not KeepSignIn then
        DelTree(root + '\webview2' + VariantSuffixS, True, True, True);
    end
    else begin
      if DirExists(dataDir) then begin
        if FindFirst(dataDir + '\*', findRec) then begin
          try
            repeat
              entry := findRec.Name;
              if (entry <> '.') and (entry <> '..') then begin
                { Everything goes except what the user kept: the films (data\matches) and
                  the sign-in and settings (data\auth). }
                if not ((KeepFilms and (entry = 'matches')) or (KeepSignIn and (entry = 'auth'))) then
                  DeleteDataChild(dataDir, entry);
              end;
            until not FindNext(findRec);
          finally
            FindClose(findRec);
          end;
        end;
      end;
      if not KeepSignIn then begin
        DelTree(root + '\webview2' + VariantSuffixS, True, True, True);
        DeleteFile(root + '\window.json');
      end;
#if VariantSuffix == ""
      DelTree(root + '\bin', True, True, True);
#endif
    end;
    RemoveDir(dataDir);
    RemoveDir(root);
  except
    { A locked file or folder must not abort the uninstall; whatever could not go stays. }
    Log('Hindsight uninstall: the data cleanup stopped early; some files may remain.');
  end;
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
begin
  if CurUninstallStep = usUninstall then begin
    { Decide before any file goes, and store the answer: the uninstaller deletes this
      build's own files between usUninstall and usPostUninstall. }
    OtherBuildPresent := OtherBuildInRoot;
    if OtherBuildPresent then begin
      KeepFilms := True;
      KeepSignIn := True;
      if UninstallSilent then
        ApplySilentKeepSeams;
      if not UninstallSilent then
        MsgBox('Another Hindsight build on this PC uses the same films, maps and sign-in, so they stay. Only this build''s own files are removed.', mbInformation, MB_OK);
    end
    else begin
      AskUninstallChoices;
    end;
  end
  else if CurUninstallStep = usPostUninstall then begin
    CleanAppDataRoot;
  end;
end;
