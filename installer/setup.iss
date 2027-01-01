; The Windows installer of Noop, for NSH Setup (https://github.com/huacnlee/nsh-setup). build.ps1 compiles it:
;     installer/build.ps1 -Folder <the unpacked app> -Version <version> -Output <setup.exe>
;
; It is the script that `nsh package --target windows` writes, with the look of Noop (theme.json, icon.png).
#ifndef Folder
  #error Name the unpacked app with /DFolder=
#endif

[Setup]
AppId=dev.noop.app
AppName=Noop
AppVersion={#Version}
AppVerName=Noop {#Version}
AppPublisher=Jason Lee
AppPublisherURL=https://github.com/huacnlee/noop
AppSupportURL=https://github.com/huacnlee/noop/issues
VersionInfoVersion={#FileVersion}
DefaultDirName={autopf}\Noop
DefaultGroupName=Noop
DisableProgramGroupPage=yes
DisableDirPage=auto
PrivilegesRequired=lowest
; The app is for 64-bit Windows alone. Without this, Setup is a 32-bit program.
SetupArchitecture=x64
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
OutputBaseFilename=noop-setup
Compression=lzma2
SolidCompression=yes
MinVersion=10.0.17763
CloseApplications=force
ShowLanguageDialog=no
UsePreviousLanguage=no
UninstallDisplayIcon={app}\Noop.exe
UninstallDisplayName=Noop
SetupIconFile={#Folder}\nsh\icon.ico
WizardStyle=modern dynamic
WizardStyleFile=theme.json
WizardImageFile=icon.png
WizardSmallImageFile=icon-small.png
WizardImageFileDynamicDark=icon.png
WizardSmallImageFileDynamicDark=icon-small.png

#expr EmitLanguagesSection

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"; Flags: unchecked

[InstallDelete]
; The files of the version before.
Type: filesandordirs; Name: "{app}\nsh"
Type: files; Name: "{app}\dxcompiler.dll"
Type: files; Name: "{app}\dxcompiler.LICENSE-LLVM.txt"
Type: files; Name: "{app}\dxcompiler.LICENSE-MIT.txt"
Type: files; Name: "{app}\dxcompiler.LICENSE-MS.txt"
Type: files; Name: "{app}\WebView2Loader.dll"
Type: files; Name: "{app}\WebView2Loader.LICENSE.txt"

[Dirs]
; The uninstaller leaves a directory that was there before, as after install-client.ps1, unless it is told to remove it.
Name: "{app}"; Flags: uninsalwaysuninstall

[Files]
Source: "{#Folder}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{autoprograms}\Noop"; Filename: "{app}\Noop.exe"; AppUserModelID: "dev.noop.app"
Name: "{autodesktop}\Noop"; Filename: "{app}\Noop.exe"; AppUserModelID: "dev.noop.app"; Tasks: desktopicon

[UninstallDelete]
; What an update of the app itself brought or left.
Type: filesandordirs; Name: "{app}\nsh"
Type: files; Name: "{app}\dxcompiler.dll"
Type: files; Name: "{app}\dxcompiler.LICENSE-LLVM.txt"
Type: files; Name: "{app}\dxcompiler.LICENSE-MIT.txt"
Type: files; Name: "{app}\dxcompiler.LICENSE-MS.txt"
Type: files; Name: "{app}\WebView2Loader.dll"
Type: files; Name: "{app}\WebView2Loader.LICENSE.txt"
Type: filesandordirs; Name: "{app}\.nsh-updater-*"

[Run]
Filename: "{app}\Noop.exe"; Description: "{cm:LaunchProgram,Noop}"; Flags: nowait postinstall skipifsilent

[Code]
function NshExpandEnvironmentStrings(Source: String; Target: String; Size: DWORD): DWORD;
  external 'ExpandEnvironmentStringsW@kernel32.dll stdcall';

function NshExpand(const Value: String): String;
var
  Buffer: String;
  Size: DWORD;
begin
  Result := Value;
  Size := NshExpandEnvironmentStrings(Value, #0, 0);
  if Size = 0 then
    Exit;
  SetLength(Buffer, Size);
  if NshExpandEnvironmentStrings(Value, Buffer, Size) > 0 then
    Result := Copy(Buffer, 1, Size - 1);
end;

procedure NshForgetPath(const App: String);
var
  Path, Kept, Folder: String;
  Start, Size: Integer;
begin
  if not RegQueryStringValue(HKEY_CURRENT_USER, 'Environment', 'Path', Path) then
    Exit;
  Kept := Path + ';';
  Start := 1;
  while Start <= Length(Kept) do
  begin
    Size := Pos(';', Copy(Kept, Start, Length(Kept)));
    Folder := RemoveQuotes(NshExpand(Copy(Kept, Start, Size - 1)));
    if (CompareText(Copy(AddBackslash(Folder), 1, Length(App)), App) = 0) and (Pos(';', Folder) = 0)
      and not DirExists(Folder) then
      Delete(Kept, Start, Size)
    else
      Start := Start + Size;
  end;
  Delete(Kept, Length(Kept), 1);
  if Kept <> Path then
    RegWriteExpandStringValue(HKEY_CURRENT_USER, 'Environment', 'Path', Kept);
end;

function NshProgram(Command: String): String;
var
  Quote: Integer;
begin
  StringChangeEx(Command, #9, ' ', True);
  Result := TrimLeft(Command);
  if Copy(Result, 1, 1) = '"' then
  begin
    Delete(Result, 1, 1);
    Quote := Pos('"', Result);
    if Quote > 0 then
      Result := Copy(Result, 1, Quote - 1);
  end
  else if Pos(' ', Result) > 0 then
    Result := Copy(Result, 1, Pos(' ', Result) - 1);
  StringChangeEx(Result, '/', '\', True);
  if CompareText(Copy(Result, 1, 8), '\\?\UNC\') = 0 then
    Result := '\' + Copy(Result, 8, Length(Result))
  else if Copy(Result, 1, 4) = '\\?\' then
    Delete(Result, 1, 4);
end;

function NshRmStart(var Session: DWORD; Flags: DWORD; Key: String): DWORD;
  external 'RmStartSession@rstrtmgr.dll stdcall';
function NshRmRegister(Session: DWORD; Files: UINT; var Names: String; Apps: UINT; App: DWORD; Services: UINT; Service: DWORD): DWORD;
  external 'RmRegisterResources@rstrtmgr.dll stdcall';
function NshRmShutdown(Session: DWORD; Flags: DWORD; Status: DWORD): DWORD;
  external 'RmShutdown@rstrtmgr.dll stdcall';
function NshRmEnd(Session: DWORD): DWORD;
  external 'RmEndSession@rstrtmgr.dll stdcall';

function NshClose(Exe: String): Boolean;
var
  Session: DWORD;
  Key: String;
begin
  Result := False;
  SetLength(Key, 33);
  if NshRmStart(Session, 0, Key) <> 0 then
    Exit;
  if NshRmRegister(Session, 1, Exe, 0, 0, 0, 0) = 0 then
    Result := NshRmShutdown(Session, 1, 0) = 0;
  NshRmEnd(Session);
end;

function NshRuns(const Exe: String): Boolean;
begin
  Result := FileExists(Exe);
  if Result then
  try
    TFileStream.Create(Exe, fmOpenReadWrite or fmShareDenyNone).Free;
    Result := False;
  except
  end;
end;

procedure NshUninstall;
var
  Command, Exe: String;
begin
  Exe := ExpandConstant('{app}') + '\Noop.exe';
  while not NshClose(Exe) and NshRuns(Exe) do
    if SuppressibleMsgBox(FmtMessage(SetupMessage(msgUninstallAppRunningError), ['Noop']), mbError, MB_OKCANCEL, IDCANCEL) <> IDOK then
      Abort;
  RegDeleteKeyIncludingSubkeys(HKEY_CURRENT_USER, 'Software\Classes\AppUserModelId\dev.noop.app');
  RegDeleteKeyIncludingSubkeys(HKEY_CURRENT_USER, 'Software\Classes\CLSID\{32D5DCFE-58DA-4895-A6BB-07D4FF1E5914}');
  if not RegQueryStringValue(HKEY_CURRENT_USER, 'Software\Microsoft\Windows\CurrentVersion\Run', 'dev.noop.app', Command) then
    Exit;
  if (CompareText(NshProgram(Command), Exe) = 0)
    or (CompareText(NshProgram(NshExpand(Command)), Exe) = 0) then
    RegDeleteValue(HKEY_CURRENT_USER, 'Software\Microsoft\Windows\CurrentVersion\Run', 'dev.noop.app');
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
begin
  if CurUninstallStep = usUninstall then
    NshUninstall
  else if CurUninstallStep = usPostUninstall then
    NshForgetPath(AddBackslash(ExpandConstant('{app}')));
end;
