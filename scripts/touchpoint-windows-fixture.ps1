# This application owns every control. No desktop enumeration, input, capture,
# focus-stealing call, external process or network operation is used.
param(
    [Parameter(Mandatory=$true)][string]$Handshake,
    [Parameter(Mandatory=$true)][ValidatePattern('^[a-f0-9]{32}$')][string]$Nonce
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()
$form = New-Object System.Windows.Forms.Form
$form.Text = "UAP-FIXTURE-TITLE-$Nonce"
$form.ClientSize = New-Object System.Drawing.Size(400, 210)
$form.StartPosition = [System.Windows.Forms.FormStartPosition]::CenterScreen
$form.FormBorderStyle = [System.Windows.Forms.FormBorderStyle]::FixedDialog
$form.MaximizeBox = $false
$form.MinimizeBox = $false
$form.TopMost = $false

$label = New-Object System.Windows.Forms.Label
$label.Text = "UAP-FIXTURE-LABEL-$Nonce"
$label.Location = New-Object System.Drawing.Point(15, 15)
$label.Size = New-Object System.Drawing.Size(350, 24)
$form.Controls.Add($label)

$edit = New-Object System.Windows.Forms.TextBox
$edit.AccessibleName = "UAP-FIXTURE-EDIT-$Nonce"
$edit.AccessibleDescription = "UAP-FIXTURE-DESCRIPTION-$Nonce"
$edit.Text = "UAP-FIXTURE-VALUE-$Nonce"
$edit.Location = New-Object System.Drawing.Point(15, 50)
$edit.Size = New-Object System.Drawing.Size(350, 28)
$form.Controls.Add($edit)

$button = New-Object System.Windows.Forms.Button
$button.Text = "UAP-FIXTURE-BUTTON-$Nonce"
$button.AccessibleName = $button.Text
$button.Location = New-Object System.Drawing.Point(15, 95)
$button.Size = New-Object System.Drawing.Size(350, 34)
$form.Controls.Add($button)

$check = New-Object System.Windows.Forms.CheckBox
$check.Text = "UAP-FIXTURE-CHECK-$Nonce"
$check.AccessibleName = $check.Text
$check.Checked = $true
$check.Location = New-Object System.Drawing.Point(15, 145)
$check.Size = New-Object System.Drawing.Size(350, 30)
$form.Controls.Add($check)

# Self-close even if the launching test/controller dies.
$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 45000
$timer.Add_Tick({ $timer.Stop(); $form.Close() })
$form.Add_Shown({
    $packet = @{
        pid = [System.Diagnostics.Process]::GetCurrentProcess().Id
        hwnd = $form.Handle.ToInt64().ToString([System.Globalization.CultureInfo]::InvariantCulture)
    } | ConvertTo-Json -Compress
    [System.IO.File]::WriteAllText($Handshake, $packet, [System.Text.Encoding]::ASCII)
    $timer.Start()
})
try {
    [System.Windows.Forms.Application]::Run($form)
} finally {
    $timer.Stop()
    $timer.Dispose()
    $form.Dispose()
}
