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
            var runtime = Path.Combine(_root, "runtime", "node.exe");
            var app = Path.Combine(_root, "app");
            CheckDependencies(runtime, app);
            CheckWebViewRuntime();
            _profile = SelectOrCreateProfile(runtime, app);
            if (_profile is null) { _closing = true; Close(); return; }

            _ready = new(TaskCreationOptions.RunContinuationsAsynchronously);
            var start = NewNodeStartInfo(runtime, app);
            start.RedirectStandardInput = true;
            start.RedirectStandardOutput = true;
            start.RedirectStandardError = true;
            start.ArgumentList.Add(Path.Combine("scripts", "launch-local.mjs"));
            start.ArgumentList.Add("--profile"); start.ArgumentList.Add(_profile);
            start.ArgumentList.Add("--desktop-host"); start.ArgumentList.Add("--port"); start.ArgumentList.Add("0");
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
            if (_server is not null && !_server.HasExited) {
                SetStatus("Başlatma tamamlanamadı; yerel sunucu kapatılıyor…");
                await StopServerAsync();
            }
            MessageBox.Show(this, "UAP açılamadı.\n\n" + SafeMessage(ex),
                "UAP başlatılamadı", MessageBoxButtons.OK, MessageBoxIcon.Error);
            _closing = true; Close();
        }
    }

    private string? SelectOrCreateProfile(string runtime, string app)
    {
        Directory.CreateDirectory(AppDataRoot);
        if (File.Exists(ProfilePointer)) {
            var remembered = File.ReadAllText(ProfilePointer).Trim();
            if (IsProfile(remembered)) return Path.GetFullPath(remembered);
            File.Delete(ProfilePointer);
        }
        var choice = MessageBox.Show(this,
            "Mevcut UAP yerel profilini seçmek için Evet; yeni, ayrı bir yerel profil hazırlamak için Hayır seçin.\n\nYerel profil bu Windows kullanıcısında kalır ve bulut/AI hesabı değildir.",
            "UAP yerel profili", MessageBoxButtons.YesNoCancel, MessageBoxIcon.Question);
        return choice switch {
            DialogResult.Yes => SelectExistingProfile(),
            DialogResult.No => CreateNewProfile(runtime, app),
            _ => null
        };
    }

    private string? CreateNewProfile(string runtime, string app)
    {
        var profile = Path.Combine(AppDataRoot, "LocalProfile");
        if (Directory.Exists(profile)) {
            if (IsProfile(profile)) { SaveProfilePointer(profile); return profile; }
            MessageBox.Show(this,
                "AppData içindeki LocalProfile klasörü zaten var fakat geçerli UAP profili değil. Var olan klasöre dokunulmadı. Mevcut profili seçin veya UAP yerel kurulum yordamıyla başka profil hazırlayın.",
                "Profil klasörü kullanılamıyor", MessageBoxButtons.OK, MessageBoxIcon.Warning);
            return SelectExistingProfile();
        }

        var helper = Path.Combine(_root, "desktop", "profile-init.mjs");
        if (!File.Exists(helper)) throw new InvalidOperationException("Paket içindeki profil hazırlama bileşeni eksik.");
        var start = NewNodeStartInfo(runtime, app);
        start.ArgumentList.Add(helper); start.ArgumentList.Add("--init"); start.ArgumentList.Add(profile);
        start.RedirectStandardOutput = true; start.RedirectStandardError = true;
        using var child = Process.Start(start) ?? throw new InvalidOperationException("Yerel profil hazırlama başlatılamadı.");
        var tokenTask = child.StandardOutput.ReadToEndAsync();
        var errorTask = child.StandardError.ReadToEndAsync();
        child.WaitForExit();
        var token = tokenTask.GetAwaiter().GetResult().Trim();
        _ = errorTask.GetAwaiter().GetResult(); // Never reflect child diagnostics into UI or logs.
        if (child.ExitCode != 0 || token.Length is < 32 or > 128 || token.Any(char.IsWhiteSpace) || !IsProfile(profile))
            throw new InvalidOperationException("Yeni yerel profil hazırlanamadı. Hiçbir var olan klasör değiştirilmedi.");
        SaveProfilePointer(profile);
        using (var dialog = new TokenDialog(token)) dialog.ShowDialog(this);
        return profile;
    }

    private string? SelectExistingProfile()
    {
        using var picker = new FolderBrowserDialog {
            Description = "owner-auth.json içeren mevcut UAP yerel profil klasörünü seçin.",
            UseDescriptionForTitle = true, ShowNewFolderButton = false,
            InitialDirectory = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData)
        };
        if (picker.ShowDialog(this) != DialogResult.OK) return null;
        if (!IsProfile(picker.SelectedPath)) throw new InvalidOperationException("Seçilen klasörde geçerli owner-auth.json bulunamadı.");
        var path = Path.GetFullPath(picker.SelectedPath);
        SaveProfilePointer(path);
        return path;
    }

    private void SaveProfilePointer(string profile) => File.WriteAllText(ProfilePointer, Path.GetFullPath(profile));

    private static ProcessStartInfo NewNodeStartInfo(string runtime, string app)
    {
        var start = new ProcessStartInfo(runtime) { WorkingDirectory = app, UseShellExecute = false, CreateNoWindow = true };
        // Keep only OS/runtime variables needed by Node. User shell config,
        // credentials and provider environment never pass to the app process.
        start.Environment.Clear();
        foreach (var key in new[] { "SystemRoot", "WINDIR", "LOCALAPPDATA", "APPDATA", "USERPROFILE", "TEMP", "TMP" })
            if (Environment.GetEnvironmentVariable(key) is { Length: > 0 } value) start.Environment[key] = value;
        start.Environment["PATH"] = Path.GetDirectoryName(runtime) + Path.PathSeparator +
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Windows), "System32");
        return start;
    }

    private static void CheckDependencies(string runtime, string app)
    {
        if (!File.Exists(runtime) || !File.Exists(Path.Combine(app, "scripts", "launch-local.mjs")) ||
            !File.Exists(Path.Combine(app, "PREVIEW-MANIFEST.json")) || !File.Exists(Path.Combine(app, "node_modules", "express", "package.json")))
            throw new InvalidOperationException("UAP paket dosyaları veya yerel sunucu bağımlılığı eksik. ZIP'i temiz bir klasöre yeniden çıkarın.");
        try {
            var start = NewNodeStartInfo(runtime, app);
            start.ArgumentList.Add("--version"); start.RedirectStandardOutput = true; start.RedirectStandardError = true;
            using var child = Process.Start(start) ?? throw new InvalidOperationException();
            var versionTask = child.StandardOutput.ReadToEndAsync();
            var errorTask = child.StandardError.ReadToEndAsync();
            child.WaitForExit();
            var version = versionTask.GetAwaiter().GetResult().Trim();
            _ = errorTask.GetAwaiter().GetResult();
            if (child.ExitCode != 0 || version != "v24.24.0") throw new InvalidOperationException();
        } catch {
            throw new InvalidOperationException("Paket içindeki Node.js x64 runtime başlatılamadı. Paketi temiz bir klasöre yeniden çıkarın.");
        }
    }

    private static void CheckWebViewRuntime()
    {
        try {
            if (string.IsNullOrWhiteSpace(CoreWebView2Environment.GetAvailableBrowserVersionString())) throw new InvalidOperationException();
        } catch {
            throw new InvalidOperationException("Microsoft Edge WebView2 Runtime bulunamadı. Windows için resmi Evergreen Runtime kurulumunu denetleyin.");
        }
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
        } catch {
            // Last-resort cleanup is restricted to this directly owned Node
            // child tree after a failed/expired graceful close request.
            try { _server.Kill(entireProcessTree: true); await _server.WaitForExitAsync(); } catch { }
        }
    }

    private void SetStatus(string text)
    {
        if (IsDisposed) return;
        if (InvokeRequired) { BeginInvoke(new Action(() => SetStatus(text))); return; }
        _status.Text = text; _status.Visible = true; _view.Visible = false;
    }

    private static string SafeMessage(Exception ex) => ex switch {
        TimeoutException => "Yerel sunucu 45 saniye içinde hazır olmadı. Profil ve paket dosyalarını kontrol edin.",
        InvalidOperationException => ex.Message,
        _ => "Microsoft Edge WebView2 Runtime, yerel profil ve paket dosyalarını kontrol edin."
    };
}

internal sealed class TokenDialog : Form
{
    public TokenDialog(string token)
    {
        Text = "UAP yerel sahip anahtarı";
        Width = 640; Height = 250; MinimumSize = new System.Drawing.Size(560, 220);
        StartPosition = FormStartPosition.CenterParent; FormBorderStyle = FormBorderStyle.FixedDialog;
        MaximizeBox = false; MinimizeBox = false; ControlBox = false;
        var text = new Label { Left = 18, Top = 16, Width = 580, Height = 76,
            Text = "Bu tek kullanımlık yerel Bearer anahtarını güvenilir parola kasanıza kaydedin. UAP ekranında Yerel Bearer olarak elle girin. Anahtar tekrar gösterilmez ve dosyaya düz metin yazılmaz." };
        var field = new TextBox { Left = 18, Top = 98, Width = 580, Text = token,
            ReadOnly = true, UseSystemPasswordChar = true };
        var reveal = new CheckBox { Left = 18, Top = 136, Width = 150, Text = "Anahtarı göster" };
        reveal.CheckedChanged += (_, _) => field.UseSystemPasswordChar = !reveal.Checked;
        var copy = new Button { Left = 370, Top = 174, Width = 110, Text = "Kopyala" };
        copy.Click += (_, _) => Clipboard.SetText(token);
        var done = new Button { Left = 488, Top = 174, Width = 110, Text = "Devam et", DialogResult = DialogResult.OK };
        Controls.AddRange([text, field, reveal, copy, done]); AcceptButton = done;
    }
}
