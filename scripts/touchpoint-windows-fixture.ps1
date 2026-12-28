# Historical diagnostic fixture: the controller now uses the fixed C# executable only.
# This application owns every control. No desktop enumeration, input, capture,
# focus-stealing call, external process or network operation is used.
param(
    [Parameter(Mandatory=$true)][string]$Handshake,
    [Parameter(Mandatory=$true)][string]$StatusFile,
    [Parameter(Mandatory=$true)][ValidatePattern('^[a-f0-9]{32}$')][string]$Nonce
)
$ErrorActionPreference = 'Stop'
$script:stage = 'script_started'
$script:assembliesLoaded = $false
$script:handleCreated = $false
$script:managedVisible = $false
$script:failureCategory = 'status_write_failed'
$form = $null
$timer = $null

function Publish-FixtureStatus([string]$Stage, [string]$ErrorCategory = 'none') {
    $script:stage = $Stage
    # Only fixed synthetic stages and booleans; never error text or paths.
    $report = @{
        stage = $Stage
        assembliesLoaded = $script:assembliesLoaded
        handleCreated = $script:handleCreated
        managedVisible = $script:managedVisible
        errorCategory = $ErrorCategory
    } | ConvertTo-Json -Compress
    [System.IO.File]::WriteAllText($StatusFile, $report, [System.Text.Encoding]::ASCII)
}

try {
    Publish-FixtureStatus 'script_started'
    $script:failureCategory = 'assembly_load_failed'
    Add-Type -AssemblyName System.Windows.Forms
    Add-Type -AssemblyName System.Drawing
    $script:assembliesLoaded = $true
    Publish-FixtureStatus 'assemblies_loaded'

    $script:failureCategory = 'form_creation_failed'
    [System.Windows.Forms.Application]::EnableVisualStyles()
    $form = [System.Windows.Forms.Form]::new()
    $form.Text = "UAP-FIXTURE-TITLE-$Nonce"
    $form.ClientSize = [System.Drawing.Size]::new(400, 210)
    $form.StartPosition = [System.Windows.Forms.FormStartPosition]::CenterScreen
    $form.FormBorderStyle = [System.Windows.Forms.FormBorderStyle]::FixedDialog
    $form.MaximizeBox = $false
    $form.MinimizeBox = $false
    $form.TopMost = $false
    Publish-FixtureStatus 'form_created'

    $script:failureCategory = 'control_creation_failed'
    $label = [System.Windows.Forms.Label]::new()
    $label.Text = "UAP-FIXTURE-LABEL-$Nonce"
    $label.Location = [System.Drawing.Point]::new(15, 15)
    $label.Size = [System.Drawing.Size]::new(350, 24)
    $form.Controls.Add($label)

    $edit = [System.Windows.Forms.TextBox]::new()
    $edit.AccessibleName = "UAP-FIXTURE-EDIT-$Nonce"
    $edit.AccessibleDescription = "UAP-FIXTURE-DESCRIPTION-$Nonce"
    $edit.Text = "UAP-FIXTURE-VALUE-$Nonce"
    $edit.Location = [System.Drawing.Point]::new(15, 50)
    $edit.Size = [System.Drawing.Size]::new(350, 28)
    $form.Controls.Add($edit)

    $button = [System.Windows.Forms.Button]::new()
    $button.Text = "UAP-FIXTURE-BUTTON-$Nonce"
    $button.AccessibleName = $button.Text
    $button.Location = [System.Drawing.Point]::new(15, 95)
    $button.Size = [System.Drawing.Size]::new(350, 34)
    $form.Controls.Add($button)

    $check = [System.Windows.Forms.CheckBox]::new()
    $check.Text = "UAP-FIXTURE-CHECK-$Nonce"
    $check.AccessibleName = $check.Text
    $check.Checked = $true
    $check.Location = [System.Drawing.Point]::new(15, 145)
    $check.Size = [System.Drawing.Size]::new(350, 30)
    $form.Controls.Add($check)
    Publish-FixtureStatus 'controls_created'

    # Establish the own HWND and visibility synchronously. Do not depend on a
    # Shown event callback to deliver the handshake (delegate exceptions may
    # otherwise be swallowed by the WinForms message loop).
    $script:failureCategory = 'handle_creation_failed'
    $hwnd = $form.Handle
    $script:handleCreated = $form.IsHandleCreated -and $hwnd -ne [IntPtr]::Zero
    if (-not $script:handleCreated) { throw 'fixture handle missing' }
    Publish-FixtureStatus 'handle_created'

    $script:failureCategory = 'window_show_failed'
    $form.Show()
    $form.Update()
    $script:managedVisible = $form.Visible
    Publish-FixtureStatus 'window_shown'
    if (-not $script:managedVisible) {
        Publish-FixtureStatus 'window_shown' 'managed_window_not_visible'
        exit 2
    }

    # Self-close even if the launching test/controller dies.
    $script:failureCategory = 'timer_creation_failed'
    $timer = [System.Windows.Forms.Timer]::new()
    $timer.Interval = 45000
    $timer.Add_Tick({ $timer.Stop(); $form.Close() })
    $timer.Start()

    $script:failureCategory = 'handshake_write_failed'
    $packet = @{
        pid = [System.Diagnostics.Process]::GetCurrentProcess().Id
        hwnd = $hwnd.ToInt64().ToString([System.Globalization.CultureInfo]::InvariantCulture)
    } | ConvertTo-Json -Compress
    [System.IO.File]::WriteAllText($Handshake, $packet, [System.Text.Encoding]::ASCII)
    Publish-FixtureStatus 'handshake_written'

    $script:failureCategory = 'message_loop_failed'
    Publish-FixtureStatus 'message_loop_entered'
    [System.Windows.Forms.Application]::Run($form)
    Publish-FixtureStatus 'message_loop_exited'
} catch {
    try { Publish-FixtureStatus $script:stage $script:failureCategory } catch { }
    exit 1
} finally {
    if ($null -ne $timer) {
        $timer.Stop()
        $timer.Dispose()
    }
    if ($null -ne $form) { $form.Dispose() }
}
