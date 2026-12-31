using System.Diagnostics;
using System.Text.RegularExpressions;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;
using System.Windows.Forms;

namespace UapDesktopHost;

internal static class Program
{
    [STAThread]
    private static void Main()
    {
        ApplicationConfiguration.Initialize();
        Application.Run(new MainWindow());
    }
}

internal sealed class MainWindow : Form
{
    private readonly WebView2 _view = new() { Dock = DockStyle.Fill, Visible = false };
    private readonly Label _status = new() { Dock = DockStyle.Fill, TextAlign = System.Drawing.ContentAlignment.MiddleCenter,
        Font = new System.Drawing.Font("Segoe UI", 11), Text = "UAP yerel çalışma profili bekleniyor…" };
    private Process? _server;
    private TaskCompletionSource<Uri>? _ready;
    private bool _closing;
    private Uri? _origin;
    private string? _profile;
    private readonly string _root = Directory.GetParent(AppContext.BaseDirectory.TrimEnd(Path.DirectorySeparatorChar))!.FullName;

    public MainWindow()
    {
        Text = "Universal AI Platform";
        Width = 1280; Height = 820; MinimumSize = new System.Drawing.Size(900, 620);
        StartPosition = FormStartPosition.CenterScreen;
        Controls.Add(_view); Controls.Add(_status);
        Shown += async (_, _) => await StartAsync();
        FormClosing += OnFormClosing;
    }

    private string AppDataRoot => Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "UAP", "Desktop");
    private string ProfilePointer => Path.Combine(AppDataRoot, "selected-profile.txt");

    private async Task StartAsync()
    {
        try
        {
            _profile = SelectExistingProfile();
            if (_profile is null) { _closing = true; Close(); return; }
            var runtime = Path.Combine(_root, "runtime", "node.exe");
            var app = Path.Combine(_root, "app");
            if (!File.Exists(runtime) || !File.Exists(Path.Combine(app, "scripts", "launch-local.mjs")))
                throw new InvalidOperationException("UAP taşınabilir dosyaları eksik. Paketi temiz bir klasöre yeniden çıkarın.");

            _ready = new(TaskCreationOptions.RunContinuationsAsynchronously);
            var start = new ProcessStartInfo(runtime) {
                WorkingDirectory = app, UseShellExecute = false, CreateNoWindow = true,
                RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true
            };
            start.ArgumentList.Add(Path.Combine("scripts", "launch-local.mjs"));
            start.ArgumentList.Add("--profile"); start.ArgumentList.Add(_profile);
            start.ArgumentList.Add("--desktop-host"); start.ArgumentList.Add("--port"); start.ArgumentList.Add("0");
            // Keep only the OS/runtime variables needed by Node. User shell
            // configuration, credentials and provider environment never pass.
            start.Environment.Clear();
            foreach (var key in new[] { "SystemRoot", "WINDIR", "LOCALAPPDATA", "APPDATA", "USERPROFILE", "TEMP", "TMP" })
                if (Environment.GetEnvironmentVariable(key) is { Length: > 0 } value) start.Environment[key] = value;
            start.Environment["PATH"] = Path.GetDirectoryName(runtime) + Path.PathSeparator +
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Windows), "System32");
            _server = new Process { StartInfo = start, EnableRaisingEvents = true };
            _server.OutputDataReceived += (_, e) => ObserveServerLine(e.Data);
            _server.ErrorDataReceived += (_, e) => { if (e.Data is not null && e.Data.StartsWith("UAP-LAUNCH:", StringComparison.Ordinal)) SetStatus("Yerel sunucu başlatılamadı. Profil ve paket dosyalarını kontrol edin."); };
            _server.Exited += (_, _) => _ready.TrySetException(new InvalidOperationException("Yerel sunucu kapandı."));
            if (!_server.Start()) throw new InvalidOperationException("Yerel sunucu başlatılamadı.");
            _server.BeginOutputReadLine(); _server.BeginErrorReadLine();
            var uri = await _ready.Task.WaitAsync(TimeSpan.FromSeconds(45));
            _origin = new Uri(uri.GetLeftPart(UriPartial.Authority));
            SetStatus("UAP yerel ekranı yükleniyor…");
            await InitializeWebViewAsync(uri);
        }
        catch (Exception ex)
        {
            SetStatus("UAP açılamadı. " + SafeMessage(ex));
            if (_server is not null && !_server.HasExited) await StopServerAsync();
            await Task.Delay(1800);
            _closing = true; Close();
        }
    }

    private string? SelectExistingProfile()
    {
        Directory.CreateDirectory(AppDataRoot);
        if (File.Exists(ProfilePointer))
        {
            var remembered = File.ReadAllText(ProfilePointer).Trim();
            if (IsProfile(remembered)) return Path.GetFullPath(remembered);
        }
        using var picker = new FolderBrowserDialog {
            Description = "Daha önce oluşturduğunuz UAP yerel profil klasörünü seçin. Yeni profil oluşturmak için mevcut yerel kurulum sihirbazını kullanın.",
            UseDescriptionForTitle = true, ShowNewFolderButton = false,
            InitialDirectory = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData)
        };
        if (picker.ShowDialog(this) != DialogResult.OK) return null;
        if (!IsProfile(picker.SelectedPath)) throw new InvalidOperationException("Seçilen klasörde geçerli owner-auth.json bulunamadı.");
        File.WriteAllText(ProfilePointer, Path.GetFullPath(picker.SelectedPath));
        return Path.GetFullPath(picker.SelectedPath);
    }

    private static bool IsProfile(string path)
    {
        try { return Path.IsPathFullyQualified(path) && Directory.Exists(path) && File.Exists(Path.Combine(path, "owner-auth.json")); }
        catch { return false; }
    }

    private void ObserveServerLine(string? line)
    {
        if (line is null || _ready is null) return;
        var match = Regex.Match(line, "^Universal AI Platform listening on (http://127\\.0\\.0\\.1:[1-9][0-9]{0,4})$", RegexOptions.CultureInvariant);
        if (match.Success && Uri.TryCreate(match.Groups[1].Value, UriKind.Absolute, out var uri) && uri.Port <= 65535)
            _ready.TrySetResult(uri);
    }

    private async Task InitializeWebViewAsync(Uri startUri)
    {
        var data = Path.Combine(AppDataRoot, "WebView2");
        Directory.CreateDirectory(data);
        var environment = await CoreWebView2Environment.CreateAsync(null, data);
        await _view.EnsureCoreWebView2Async(environment);
        var core = _view.CoreWebView2;
        core.Settings.AreDevToolsEnabled = false;
        core.Settings.AreDefaultContextMenusEnabled = false;
        core.Settings.IsStatusBarEnabled = false;
        core.Settings.IsWebMessageEnabled = false;
        core.Settings.AreBrowserAcceleratorKeysEnabled = true;
        core.NavigationStarting += (_, e) => {
            if (!IsAllowed(e.Uri)) e.Cancel = true;
        };
        core.NewWindowRequested += (_, e) => e.Handled = true;
        core.PermissionRequested += (_, e) => e.State = CoreWebView2PermissionState.Deny;
        core.DownloadStarting += (_, e) => {
            // Preserve ordinary, user-initiated UAP downloads; never auto-open.
            e.Handled = false;
        };
        core.ProcessFailed += (_, _) => SetStatus("UAP görünüm bileşeni beklenmedik şekilde kapandı. Uygulamayı kapatıp yeniden açın.");
        core.NavigationCompleted += (_, e) => {
            if (e.IsSuccess) { _view.Visible = true; _status.Visible = false; }
            else SetStatus("Yerel UAP sayfası yüklenemedi. Uygulamayı kapatıp yeniden açın.");
        };
        _view.Source = startUri;
    }

    private bool IsAllowed(string value)
    {
        if (_origin is null || !Uri.TryCreate(value, UriKind.Absolute, out var uri)) return false;
        return uri.Scheme == Uri.UriSchemeHttp && uri.Host == "127.0.0.1" && uri.Port == _origin.Port &&
            string.IsNullOrEmpty(uri.UserInfo) && string.IsNullOrEmpty(uri.Fragment);
    }

    private void OnFormClosing(object? sender, FormClosingEventArgs e)
    {
        if (_closing) return;
        if (_server is null || _server.HasExited) { _closing = true; return; }
        e.Cancel = true;
        _ = CloseAfterDrainAsync();
    }

    private async Task CloseAfterDrainAsync()
    {
        Enabled = false; SetStatus("Yerel oturum güvenli biçimde kapatılıyor…");
        await StopServerAsync();
        _closing = true;
        Close();
    }

    private async Task StopServerAsync()
    {
        if (_server is null) return;
        try {
            if (!_server.HasExited) {
                await _server.StandardInput.WriteLineAsync("UAP_DESKTOP_CLOSE_V1");
                await _server.StandardInput.FlushAsync();
                using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(30));
                await _server.WaitForExitAsync(timeout.Token);
            }
        } catch (OperationCanceledException) {
            // Last-resort cleanup is restricted to this directly owned Node
            // child tree after the existing server drain deadline has elapsed.
            try { _server.Kill(entireProcessTree: true); await _server.WaitForExitAsync(); } catch { }
        } catch { }
    }

    private void SetStatus(string text)
    {
        if (IsDisposed) return;
        if (InvokeRequired) { BeginInvoke(new Action(() => SetStatus(text))); return; }
        _status.Text = text; _status.Visible = true; _view.Visible = false;
    }

    private static string SafeMessage(Exception ex) => ex is TimeoutException
        ? "Sunucu 45 saniye içinde hazır olmadı."
        : "Microsoft Edge WebView2 Runtime ve paket dosyalarını kontrol edin.";
}
