; Inno Setup 6 script for the TallyBridge agent (Windows service). Built in CI:
;   iscc /DAppVersion=0.3.0 /DCloudUrl=https://... packaging\agent\tallybridge-agent.iss
; Needs dist\agent\tallybridge-agent.exe (scripts/build-agent.mjs) and dist\agent\WinSW-x64.exe
; (downloaded and checked against its SHA-256 in CI). Signed in CI when a certificate is configured.
;
; What it does: installs to Program Files, makes %ProgramData%\TallyBridge\agent readable only by
; SYSTEM, Administrators and Local Service, asks for the enrolment code, enrols, installs and starts
; the service, then shows the first pairing code. Writing to Tally stays OFF until an administrator
; edits agent.env (safety rule 5). Uninstalling keeps the data folder: the history is the record.
; VERIFY-ON-TALLY (VERIFY.md P4): run the installer, upgrade and uninstall on a real Tally computer.

#ifndef AppVersion
  #define AppVersion "0.0.0"
#endif
#ifndef CloudUrl
  #define CloudUrl "http://localhost:8787"
#endif

[Setup]
AppId={{6B0E1A52-6C1D-4E36-9E8B-2A7C5D3F0B11}
AppName=TallyBridge Agent
AppVersion={#AppVersion}
AppPublisher=TallyBridge
DefaultDirName={autopf}\TallyBridge Agent
DisableProgramGroupPage=yes
PrivilegesRequired=admin
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
OutputDir=..\..\dist\installers
OutputBaseFilename=TallyBridge-Agent-Setup-{#AppVersion}
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
UninstallDisplayName=TallyBridge Agent
CloseApplications=no

[Files]
Source: "..\..\dist\agent\tallybridge-agent.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\..\dist\agent\WinSW-x64.exe"; DestDir: "{app}"; DestName: "tallybridge-agent-service.exe"; Flags: ignoreversion
Source: "tallybridge-agent-service.xml"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\..\dist\agent\THIRD-PARTY-NOTICES.txt"; DestDir: "{app}"; Flags: ignoreversion
Source: "README.txt"; DestDir: "{app}"; Flags: ignoreversion isreadme

[Dirs]
Name: "{commonappdata}\TallyBridge\agent"; Flags: uninsneveruninstall
Name: "{commonappdata}\TallyBridge\agent\logs"; Flags: uninsneveruninstall

[UninstallRun]
Filename: "{app}\tallybridge-agent-service.exe"; Parameters: "stop"; Flags: runhidden waituntilterminated; RunOnceId: "StopService"
Filename: "{app}\tallybridge-agent-service.exe"; Parameters: "uninstall"; Flags: runhidden waituntilterminated; RunOnceId: "RemoveService"

[Code]
var
  SetupPage: TInputQueryWizardPage;

function DataDir(): String;
begin
  Result := ExpandConstant('{commonappdata}\TallyBridge\agent');
end;

function IsEnrolled(): Boolean;
begin
  Result := FileExists(DataDir() + '\agent.json');
end;

procedure InitializeWizard();
begin
  SetupPage := CreateInputQueryPage(wpSelectDir, 'Connect to TallyBridge',
    'Enrolment code from the TallyBridge app (Connect → Tally computer).',
    'The agent connects out to TallyBridge; nothing on this computer is opened to the internet. ' +
    'Tally''s own port stays on this computer.');
  SetupPage.Add('Enrolment code:', False);
  SetupPage.Add('TallyBridge address:', False);
  SetupPage.Add('Tally port on this computer (usually 9000):', False);
  SetupPage.Add('Tally company to use by default (exact name, optional):', False);
  SetupPage.Values[1] := '{#CloudUrl}';
  SetupPage.Values[2] := '9000';
end;

function ShouldSkipPage(PageID: Integer): Boolean;
begin
  // An upgrade keeps the existing enrolment and settings.
  Result := (PageID = SetupPage.ID) and IsEnrolled();
end;

function NextButtonClick(CurPageID: Integer): Boolean;
begin
  Result := True;
  if (CurPageID = SetupPage.ID) then begin
    if Trim(SetupPage.Values[0]) = '' then begin
      MsgBox('Type the enrolment code shown in the TallyBridge app.', mbError, MB_OK);
      Result := False;
    end else if StrToIntDef(Trim(SetupPage.Values[2]), 0) <= 0 then begin
      MsgBox('The Tally port must be a number, usually 9000.', mbError, MB_OK);
      Result := False;
    end;
  end;
end;

function Run(const FileName, Params: String): Integer;
var
  Code: Integer;
begin
  if not Exec(FileName, Params, '', SW_HIDE, ewWaitUntilTerminated, Code) then
    Code := -1;
  Result := Code;
end;

procedure LockDownDataFolder();
begin
  // SYSTEM, Administrators and Local Service only; nothing inherited from ProgramData.
  Run(ExpandConstant('{sys}\icacls.exe'),
    '"' + DataDir() + '" /inheritance:r /grant:r *S-1-5-18:(OI)(CI)F *S-1-5-32-544:(OI)(CI)F *S-1-5-19:(OI)(CI)M /T /Q');
end;

procedure WriteSettings();
var
  Env: String;
begin
  if FileExists(DataDir() + '\agent.env') then exit;
  Env :=
    '# TallyBridge agent settings. Restart the "TallyBridge Agent" service after changing them.' + #13#10 +
    'TALLYBRIDGE_CLOUD_URL=' + Trim(SetupPage.Values[1]) + #13#10 +
    'TALLY_HOST=127.0.0.1' + #13#10 +
    'TALLY_PORT=' + Trim(SetupPage.Values[2]) + #13#10 +
    'TALLY_COMPANY=' + Trim(SetupPage.Values[3]) + #13#10 +
    '# Writing to Tally is OFF until you set this to true and list the exact companies below.' + #13#10 +
    'TALLY_WRITE_ENABLED=false' + #13#10 +
    'WRITE_ALLOWED_COMPANIES=' + #13#10 +
    'TALLY_EDUCATIONAL=false' + #13#10;
  SaveStringToFile(DataDir() + '\agent.env', Env, False);
end;

procedure ShowPairingCode();
var
  OutFile: String;
  Lines: TArrayOfString;
  I: Integer;
  Msg: String;
begin
  OutFile := ExpandConstant('{tmp}\pairing.txt');
  Exec(ExpandConstant('{cmd}'), '/C ""' + ExpandConstant('{app}\tallybridge-agent.exe') + '" --pairing-code > "' + OutFile + '" 2>&1"',
    DataDir(), SW_HIDE, ewWaitUntilTerminated, I);
  Msg := '';
  if LoadStringsFromFile(OutFile, Lines) then
    for I := 0 to GetArrayLength(Lines) - 1 do Msg := Msg + Lines[I] + #13#10;
  DeleteFile(OutFile);
  MsgBox('The TallyBridge agent is running.' + #13#10#13#10 + Msg, mbInformation, MB_OK);
end;

procedure CurStepChanged(CurStep: TSetupStep);
var
  Svc, Agent: String;
  Code: Integer;
begin
  if CurStep = ssInstall then begin
    // Upgrade: stop the running service before its files are replaced.
    if FileExists(ExpandConstant('{app}\tallybridge-agent-service.exe')) then
      Run(ExpandConstant('{app}\tallybridge-agent-service.exe'), 'stop');
  end;
  if CurStep <> ssPostInstall then exit;
  Svc := ExpandConstant('{app}\tallybridge-agent-service.exe');
  Agent := ExpandConstant('{app}\tallybridge-agent.exe');
  LockDownDataFolder();
  if not IsEnrolled() then begin
    WriteSettings();
    Code := Run(Agent, '--data "' + DataDir() + '" --cloud "' + Trim(SetupPage.Values[1]) + '" --enrol "' + Trim(SetupPage.Values[0]) + '" --no-start');
    if Code <> 0 then begin
      MsgBox('Enrolment failed (the code may have expired or been used). Get a new code in the TallyBridge app, then run this installer again.', mbError, MB_OK);
      exit;
    end;
    LockDownDataFolder();
  end;
  Run(Svc, 'install');
  Run(Svc, 'start');
  ShowPairingCode();
end;
