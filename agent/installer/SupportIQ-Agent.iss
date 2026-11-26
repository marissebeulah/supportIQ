; SupportIQ Agent installer (Inno Setup 6).
;
; Build the agent first, then compile this script:
;   npm run build:installer
;
; The portal downloads this setup under a name that carries the pairing details:
;   SupportIQ-Agent-Setup-<hex(server URL)>-<CODE>.exe
; ReadPairingFromName below decodes it, so the customer never types a server or
; code. Keeping the details in the name leaves the signed exe untouched.

#ifndef AppVersion
  #define AppVersion "1.0.9"
#endif

#define AppName "SupportIQ Agent"
#define AppPublisher "SupportIQ"

[Setup]
AppId={{7D2E4F61-3A8B-4C59-9E14-5B6C0D7A2F38}
AppName={#AppName}
AppVersion={#AppVersion}
AppVerName={#AppName} {#AppVersion}
AppPublisher={#AppPublisher}
DefaultDirName={localappdata}\Programs\SupportIQ
DefaultGroupName=SupportIQ
DisableProgramGroupPage=yes
DisableWelcomePage=yes
DisableDirPage=yes
DisableReadyPage=yes
PrivilegesRequired=lowest
MinVersion=10.0
OutputDir=..\build
OutputBaseFilename=SupportIQ-Agent-Setup
SetupIconFile=..\assets\supportiq.ico
WizardImageFile=..\assets\wizard-large.bmp
WizardSmallImageFile=..\assets\wizard-small.bmp
UninstallDisplayIcon={app}\SupportIQ-Agent.exe
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
CloseApplications=no
VersionInfoCompany={#AppPublisher}
VersionInfoDescription={#AppName} Setup
VersionInfoProductName={#AppName}
VersionInfoProductVersion={#AppVersion}
VersionInfoVersion={#AppVersion}

[Files]
Source: "..\build\SupportIQ-Agent.exe"; DestDir: "{app}"; Flags: ignoreversion

[Icons]
Name: "{group}\SupportIQ Agent"; Filename: "{app}\SupportIQ-Agent.exe"
Name: "{group}\Uninstall SupportIQ Agent"; Filename: "{uninstallexe}"

[Registry]
; The agent adds this value itself when start-with-Windows is enabled.
Root: HKCU; Subkey: "Software\Microsoft\Windows\CurrentVersion\Run"; ValueType: none; ValueName: "SupportIQAgent"; Flags: dontcreatekey uninsdeletevalue

[Run]
Filename: "{app}\SupportIQ-Agent.exe"; Parameters: "{code:GetAgentParams}"; Description: "Start the SupportIQ Agent"; StatusMsg: "Starting the SupportIQ Agent..."; Flags: nowait

[UninstallRun]
Filename: "{sys}\taskkill.exe"; Parameters: "/F /IM SupportIQ-Agent.exe"; Flags: runhidden; RunOnceId: "StopSupportIQAgent"

[Code]
var
  PairServer: String;
  PairCode: String;

function LastPos(const Sub, S: String): Integer;
var
  Found, Start: Integer;
begin
  Result := 0;
  Start := 1;
  while Start <= Length(S) do
  begin
    Found := Pos(Sub, Copy(S, Start, Length(S) - Start + 1));
    if Found = 0 then Break;
    Result := Start + Found - 1;
    Start := Result + 1;
  end;
end;

function HexDigit(C: Char): Integer;
begin
  if (C >= '0') and (C <= '9') then Result := Ord(C) - Ord('0')
  else if (C >= 'a') and (C <= 'f') then Result := Ord(C) - Ord('a') + 10
  else if (C >= 'A') and (C <= 'F') then Result := Ord(C) - Ord('A') + 10
  else Result := -1;
end;

function HexDecode(const Hex: String): String;
var
  I, High, Low: Integer;
begin
  Result := '';
  I := 1;
  while I + 1 <= Length(Hex) do
  begin
    High := HexDigit(Hex[I]);
    Low := HexDigit(Hex[I + 1]);
    if (High < 0) or (Low < 0) then
    begin
      Result := '';
      Exit;
    end;
    Result := Result + Chr(High * 16 + Low);
    I := I + 2;
  end;
end;

function OnlyCodeChars(const Value: String): Boolean;
var
  I: Integer;
begin
  Result := True;
  for I := 1 to Length(Value) do
    if not (((Value[I] >= 'A') and (Value[I] <= 'Z')) or
            ((Value[I] >= '0') and (Value[I] <= '9'))) then
    begin
      Result := False;
      Exit;
    end;
end;

{ The server names the download SupportIQ-Agent-Setup-<hex(server)>-<code>.exe.
  Reading the setup's own filename keeps the signed file unmodified; a payload
  appended to the exe would invalidate its Authenticode signature. }
procedure ReadPairingFromName;
var
  Name, Body, Encoded, Code: String;
  P: Integer;
begin
  PairServer := '';
  PairCode := '';
  Name := ExtractFileName(ExpandConstant('{srcexe}'));
  if Lowercase(Copy(Name, 1, Length('SupportIQ-Agent-Setup-'))) <>
     Lowercase('SupportIQ-Agent-Setup-') then Exit;
  Body := Copy(Name, Length('SupportIQ-Agent-Setup-') + 1, Length(Name));
  if Lowercase(Copy(Body, Length(Body) - 3, 4)) = '.exe' then
    Body := Copy(Body, 1, Length(Body) - 4);
  P := LastPos('-', Body);
  if P = 0 then Exit;
  Encoded := Copy(Body, 1, P - 1);
  Code := Copy(Body, P + 1, Length(Body));
  { Browsers may append " (1)" to a repeated download; the code is the first
    eight alphanumeric characters after the last dash. }
  Code := Copy(Code, 1, 8);
  if (Length(Code) <> 8) or not OnlyCodeChars(Code) then Exit;
  PairServer := HexDecode(Encoded);
  if PairServer = '' then Exit;
  PairCode := Code;
end;

function GetAgentParams(Param: String): String;
begin
  if (PairServer <> '') and (PairCode <> '') then
    Result := '--server=' + PairServer + ' --code=' + PairCode
  else
    Result := '';
end;

procedure EnsureAgentConfig;
var
  ConfigDir, ConfigPath: String;
  Defaults: AnsiString;
begin
  ConfigDir := ExpandConstant('{userappdata}\SupportIQ');
  ConfigPath := ConfigDir + '\agent.json';
  { Keep an existing pairing and the user's auto-start choice. }
  if FileExists(ConfigPath) then Exit;
  ForceDirectories(ConfigDir);
  Defaults := '{"serverUrl":"","fallbackServerUrl":"","token":"","deviceId":0,"deviceName":"","autoStart":"true"}';
  SaveStringToFile(ConfigPath, Defaults, False);
end;

procedure CurStepChanged(CurStep: TSetupStep);
var
  ResultCode: Integer;
begin
  if CurStep = ssInstall then
  begin
    { Replace the tray app cleanly instead of failing on a locked exe. }
    Exec(ExpandConstant('{sys}\taskkill.exe'), '/F /IM SupportIQ-Agent.exe', '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
    Sleep(700);
  end;
  if CurStep = ssPostInstall then
    EnsureAgentConfig;
end;

function InitializeSetup: Boolean;
begin
  ReadPairingFromName;
  Result := True;
end;
