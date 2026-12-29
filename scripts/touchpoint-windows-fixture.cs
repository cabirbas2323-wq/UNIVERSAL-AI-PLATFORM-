// Fixed synthetic fixture. The controller compiles this source using the
// Windows .NET Framework compiler into its private temporary directory.
// No external inputs beyond its own handshake/status paths and nonce.
using System;
using System.Diagnostics;
using System.Drawing;
using System.Globalization;
using System.IO;
using System.Runtime.CompilerServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Windows.Forms;

internal static class UapFixture
{
    private sealed class Facts
    {
        private readonly string path;
        internal string Stage = "program_started";
        internal string ErrorCategory = "status_write_failed";
        internal bool AssembliesLoaded;
        internal bool HandleCreated;
        internal bool ManagedVisible;

        internal Facts(string path) { this.path = path; }

        internal void Report(string stage, string errorCategory)
        {
            Stage = stage;
            // All strings are fixed stage/error enums, never exception text.
            string packet = "{\"stage\":\"" + stage + "\",\"assembliesLoaded\":" +
                JsonBool(AssembliesLoaded) + ",\"handleCreated\":" + JsonBool(HandleCreated) +
                ",\"managedVisible\":" + JsonBool(ManagedVisible) + ",\"errorCategory\":\"" +
                errorCategory + "\"}";
            File.WriteAllText(path, packet, Encoding.ASCII);
        }

        private static string JsonBool(bool value) { return value ? "true" : "false"; }
    }

    [STAThread]
    private static int Main(string[] args)
    {
        if (args.Length != 3 || !Regex.IsMatch(args[2], "\\A[a-f0-9]{32}\\z"))
            return 1;
        Facts facts = new Facts(args[1]);
        try
        {
            // Record actual process entry before resolving WinForms types.
            facts.Report("program_started", "none");
            facts.ErrorCategory = "assembly_load_failed";
            return RunFixture(args[0], args[2], facts);
        }
        catch
        {
            try { facts.Report(facts.Stage, facts.ErrorCategory); }
            catch { /* not a reason to expose raw errors */ }
            return 1;
        }
    }

    // Keep WinForms JIT/assembly loading out of Main's initial reporting.
    [MethodImpl(MethodImplOptions.NoInlining)]
    private static int RunFixture(string handshake, string nonce, Facts facts)
    {
        facts.AssembliesLoaded = true;
        facts.Report("assemblies_loaded", "none");
        facts.ErrorCategory = "form_creation_failed";
        Application.EnableVisualStyles();
        using (Form form = new Form())
        using (Timer timer = new Timer())
        {
            form.Text = "UAP-FIXTURE-TITLE-" + nonce;
            form.ClientSize = new Size(400, 210);
            form.StartPosition = FormStartPosition.CenterScreen;
            form.FormBorderStyle = FormBorderStyle.FixedDialog;
            form.MaximizeBox = false;
            form.MinimizeBox = false;
            form.TopMost = false;
            facts.Report("form_created", "none");

            facts.ErrorCategory = "control_creation_failed";
            Label label = new Label();
            label.Text = "UAP-FIXTURE-LABEL-" + nonce;
            label.Location = new Point(15, 15);
            label.Size = new Size(350, 24);
            form.Controls.Add(label);

            TextBox edit = new TextBox();
            edit.AccessibleName = "UAP-FIXTURE-EDIT-" + nonce;
            edit.AccessibleDescription = "UAP-FIXTURE-DESCRIPTION-" + nonce;
            edit.Text = "UAP-FIXTURE-VALUE-" + nonce;
            edit.Location = new Point(15, 50);
            edit.Size = new Size(350, 28);
            form.Controls.Add(edit);

            Button button = new Button();
            button.Text = "UAP-FIXTURE-BUTTON-" + nonce;
            button.AccessibleName = button.Text;
            button.Location = new Point(15, 95);
            button.Size = new Size(350, 34);
            form.Controls.Add(button);

            CheckBox check = new CheckBox();
            check.Text = "UAP-FIXTURE-CHECK-" + nonce;
            check.AccessibleName = check.Text;
            check.Checked = true;
            check.Location = new Point(15, 145);
            check.Size = new Size(350, 30);
            form.Controls.Add(check);
            facts.Report("controls_created", "none");

            facts.ErrorCategory = "handle_creation_failed";
            IntPtr hwnd = form.Handle;
            facts.HandleCreated = form.IsHandleCreated && hwnd != IntPtr.Zero;
            if (!facts.HandleCreated)
            {
                facts.Report("handle_created", "handle_creation_failed");
                return 1;
            }
            facts.Report("handle_created", "none");

            facts.ErrorCategory = "window_show_failed";
            form.Show();
            form.Update();
            facts.ManagedVisible = form.Visible;
            facts.Report("window_shown", facts.ManagedVisible ? "none" : "managed_window_not_visible");
            if (!facts.ManagedVisible)
                return 2;

            facts.ErrorCategory = "timer_creation_failed";
            timer.Interval = 45000;
            timer.Tick += delegate { timer.Stop(); form.Close(); };
            timer.Start();

            facts.ErrorCategory = "handshake_write_failed";
            int pid;
            using (Process own = Process.GetCurrentProcess()) { pid = own.Id; }
            string ready = "{\"pid\":" + pid.ToString(CultureInfo.InvariantCulture) +
                ",\"hwnd\":\"" + hwnd.ToInt64().ToString(CultureInfo.InvariantCulture) + "\"}";
            File.WriteAllText(handshake, ready, Encoding.ASCII);
            facts.Report("handshake_written", "none");

            facts.ErrorCategory = "message_loop_failed";
            facts.Report("message_loop_entered", "none");
            Application.Run(form);
            timer.Stop();
            facts.Report("message_loop_exited", "none");
            return 0;
        }
    }
}
