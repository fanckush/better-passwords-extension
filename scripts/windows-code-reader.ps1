# Reads Apple's 6-digit pairing code off its window after Windows Hello, so the extension can enter it
# (Windows only).
#
# Optional: scripts/setup-windows.ps1 installs it only when run with -CodeReader. The browser starts
# it as a native messaging host, for one request ({"type":"read-code","reason":"what Windows Hello
# says it's for"}), and it exits after its answer:
#   {"ok":true,"code":"123456"}  or  {"ok":false,"error":"why","message":"in words"}
#
# Windows Hello comes first, every time. Where it isn't set up, nothing is read.
#
# It looks only at windows of the helper that this same browser started for this same extension, and
# only if Apple signed that helper. It never writes the code anywhere and makes no network request.

Set-StrictMode -Version 2.0
$ErrorActionPreference = "Stop"
# Only Windows' own modules: a browser started from PowerShell 7 passes on that one's, which don't load
# here, and none from the user's folders should run.
$env:PSModulePath = Join-Path $PSHOME "Modules"

$helperName = "iCloudPasswordsExtensionHelper.exe"
# The window opens before the browser asks us; this covers a slow PC.
$waitMs = 5000

function Read-Exactly([System.IO.Stream]$Stream, [int]$Count) {
    $buffer = New-Object byte[] $Count
    $done = 0
    while ($done -lt $Count) {
        $read = $Stream.Read($buffer, $done, $Count - $done)
        if ($read -le 0) { throw "the request ended early" }
        $done += $read
    }
    return , $buffer
}

# Native messages are JSON after its length, in four bytes.
function Read-Request {
    $stream = [Console]::OpenStandardInput()
    $length = [BitConverter]::ToUInt32((Read-Exactly $stream 4), 0)
    if ($length -gt 4096) { throw "the request is too long" }
    return [System.Text.Encoding]::UTF8.GetString((Read-Exactly $stream $length)) | ConvertFrom-Json
}

function Write-Answer([hashtable]$Answer) {
    $bytes = [System.Text.Encoding]::UTF8.GetBytes((ConvertTo-Json -InputObject $Answer -Compress))
    $stream = [Console]::OpenStandardOutput()
    $stream.Write([BitConverter]::GetBytes([uint32]$bytes.Length), 0, 4)
    $stream.Write($bytes, 0, $bytes.Length)
    $stream.Flush()
}

function Get-Failure([string]$Code, [string]$Message) {
    return @{ ok = $false; error = $Code; message = $Message }
}

# The browser a host belongs to: browsers start hosts through cmd.exe, so the first parent that isn't
# cmd.exe.
function Get-BrowserId([hashtable]$Processes, [uint32]$Id) {
    $process = $Processes[$Id]
    for ($step = 0; $process -and $step -lt 8; $step++) {
        $process = $Processes[[uint32]$process.ParentProcessId]
        if ($process -and $process.Name -ne "cmd.exe") { return [uint32]$process.ProcessId }
    }
    return [uint32]0
}

# The helpers this browser started for this extension. Both get the same arguments from the browser:
# Chromium names the extension's origin, Firefox its ID.
function Get-HelperId([string]$Extension) {
    $processes = @{}
    foreach ($p in Get-CimInstance Win32_Process -Property ProcessId, ParentProcessId, Name, ExecutablePath, CommandLine) {
        $processes[[uint32]$p.ProcessId] = $p
    }
    $browser = Get-BrowserId $processes ([uint32]$PID)
    if ($browser -eq 0) { return }
    foreach ($p in $processes.Values) {
        if ($p.Name -ne $helperName -or -not $p.ExecutablePath) { continue }
        if (([string]$p.CommandLine -split '[\s"]+') -cnotcontains $Extension) { continue }
        if ((Get-BrowserId $processes ([uint32]$p.ProcessId)) -ne $browser) { continue }
        $signature = Get-AuthenticodeSignature -LiteralPath $p.ExecutablePath
        if ($signature.Status -ne "Valid" -or $signature.SignerCertificate.Subject -notmatch '(^|, )O=Apple Inc\.(,|$)') { continue }
        [int]$p.ProcessId
    }
}

# The code in the front window of these processes. A code asked for earlier (a popup closed since) can
# still be on screen; asking again opens another window, in front, and only that one's code works.
# A code is a text of six digits and nothing else, so the window's language doesn't matter.
function Get-ShownCode([int[]]$ProcessId) {
    $any = [System.Windows.Automation.Condition]::TrueCondition
    # front to back
    foreach ($window in [System.Windows.Automation.AutomationElement]::RootElement.FindAll("Children", $any)) {
        try {
            if ($ProcessId -notcontains $window.Current.ProcessId) { continue }
            $codes = @(foreach ($element in $window.FindAll("Descendants", $any)) {
                    if ($element.Current.Name -match '^\s*([0-9]{3})\s?([0-9]{3})\s*$') { $Matches[1] + $Matches[2] }
                })
            if ($codes.Count -eq 1) { return $codes[0] }
        } catch [System.Windows.Automation.ElementNotAvailableException] {
            # it closed meanwhile
            continue
        }
    }
}

# Waits for a Windows Runtime operation, which PowerShell can't do by itself.
function Wait-Operation($Operation, [type]$ResultType) {
    $asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
        $_.Name -eq "AsTask" -and $_.GetParameters().Count -eq 1 -and
        $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
    } | Select-Object -First 1
    return $asTask.MakeGenericMethod($ResultType).Invoke($null, @($Operation)).GetAwaiter().GetResult()
}

# Asks for Windows Hello. Answers nothing once confirmed, else the failure.
function Confirm-User([string]$Reason) {
    Add-Type -AssemblyName System.Runtime.WindowsRuntime
    $verifier = [Windows.Security.Credentials.UI.UserConsentVerifier, Windows.Security.Credentials.UI, ContentType = WindowsRuntime]
    $available = Wait-Operation $verifier::CheckAvailabilityAsync() ([Windows.Security.Credentials.UI.UserConsentVerifierAvailability])
    if ($available -ne "Available") { return Get-Failure "no-hello" "Windows Hello can't be used: $available." }
    # By default the prompt opens behind Apple's window; one that belongs to the window in front doesn't.
    Add-Type -Namespace BetterPasswords -Name Hello -UsingNamespace System.Runtime.InteropServices.WindowsRuntime -MemberDefinition @"
[DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
[ComImport, Guid("39E050C3-4E74-441A-8DC0-B81104DF949C"), InterfaceType(ComInterfaceType.InterfaceIsIInspectable)]
interface IInterop {
    [return: MarshalAs(UnmanagedType.IInspectable)]
    object RequestVerificationForWindowAsync(IntPtr window, [MarshalAs(UnmanagedType.HString)] string message, [In] ref Guid result);
}
public static object Request(Type verifier, IntPtr window, string message, Guid result) {
    return ((IInterop)WindowsRuntimeMarshal.GetActivationFactory(verifier)).RequestVerificationForWindowAsync(window, message, ref result);
}
"@
    $resultType = [Windows.Security.Credentials.UI.UserConsentVerificationResult]
    $operationId = [Windows.Foundation.IAsyncOperation`1].MakeGenericType($resultType).GUID
    $window = [BetterPasswords.Hello]::GetForegroundWindow()
    $result = Wait-Operation ([BetterPasswords.Hello]::Request($verifier, $window, $Reason, $operationId)) $resultType
    if ($result -ne "Verified") { return Get-Failure "not-confirmed" "Windows Hello: $result." }
}

function Read-Code([string[]]$BrowserArguments, [string]$Reason) {
    $extension = $BrowserArguments | Where-Object { $_ -cmatch '^chrome-extension://[a-p]{32}/$|^[^\\/]+@[^\\/]+$' } |
        Select-Object -First 1
    if (-not $extension) { return Get-Failure "no-extension" "The browser didn't say which extension asks." }
    $helpers = @(Get-HelperId $extension)
    if ($helpers.Count -eq 0) { return Get-Failure "no-helper" "This browser runs no helper from Apple for this extension." }

    $refused = Confirm-User $Reason
    if ($refused) { return $refused }

    Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
    $clock = [System.Diagnostics.Stopwatch]::StartNew()
    do {
        $code = Get-ShownCode $helpers
        if ($code) { return @{ ok = $true; code = $code } }
        Start-Sleep -Milliseconds 100
    } while ($clock.ElapsedMilliseconds -lt $waitMs)
    return Get-Failure "no-code" "Apple shows no code."
}

try {
    $request = Read-Request
    if ($request.type -ceq "read-code") { $answer = Read-Code $args ([string]$request.reason) }
    else { $answer = Get-Failure "unknown-request" "Unknown request." }
} catch {
    $answer = Get-Failure "failed" $_.Exception.Message
}
Write-Answer $answer
