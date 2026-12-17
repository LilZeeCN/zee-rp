// Windows x86 worker for the verified Axure RP 9.0.0.3665 installation.
// Compiled on the target Windows host with the .NET Framework csc.exe shipped by Windows.
// The source deliberately uses C# 5 syntax because that compiler does not understand newer syntax.
using System;
using System.Collections;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Text;

internal static class WindowsWorker
{
    private static string installationDirectory;
    private static string scratchDirectory;

    internal static void Emit(string kind, params object[] columns)
    {
        string[] encoded = new string[columns.Length];
        for (int i = 0; i < columns.Length; i++)
        {
            string text = Convert.ToString(columns[i], CultureInfo.InvariantCulture);
            encoded[i] = Convert.ToBase64String(Encoding.UTF8.GetBytes(text ?? string.Empty));
        }
        Console.Out.WriteLine("zee-assembly:" + kind + "\t" + string.Join("\t", encoded));
        Console.Out.Flush();
    }

    private static Assembly ResolveDependency(object sender, ResolveEventArgs request)
    {
        string simpleName = new AssemblyName(request.Name).Name;
        string candidate = Path.Combine(installationDirectory, simpleName + ".dll");
        return File.Exists(candidate) ? Assembly.LoadFrom(candidate) : null;
    }

    public static int Main(string[] args)
    {
        try
        {
            if (args == null || args.Length < 5)
                throw new ArgumentException("Windows worker requires: entry assemblyMvid command installationDir scratchDir [operation args]");
            installationDirectory = Path.GetDirectoryName(Path.GetFullPath(args[0]));
            scratchDirectory = args[4];
            AppDomain.CurrentDomain.AssemblyResolve += ResolveDependency;

            Assembly app = Assembly.LoadFrom(args[0]);
            if (!string.Equals(app.ManifestModule.ModuleVersionId.ToString(), args[1], StringComparison.OrdinalIgnoreCase))
                throw new InvalidDataException("Axure module identity changed");

            string architecture = IntPtr.Size == 4 ? "X86" : "X64";
            Emit("identity", app.GetName().Version, app.ManifestModule.ModuleVersionId, architecture, Environment.Version);
            string command = args[2];
            if (command == "probe")
                return 0;

            return AxureRuntime.Run(command, args);
        }
        catch (Exception error)
        {
            Console.Error.WriteLine(error);
            return 1;
        }
    }

    internal static string InstallationDirectory { get { return installationDirectory; } }
    internal static string ScratchDirectory { get { return scratchDirectory; } }
}

// WxPlatformServices.OpenPrototype launches the user's browser. The bridge only writes files and
// performs its own explicit browser verification later, so suppress that desktop side effect.
internal sealed class HeadlessPlatformServices : Axure.Platform.Win32.WxPlatformServices
{
    public override void OpenPrototype(string url, Axure.Platform.Browser browser)
    {
    }
}

// Keep all compile-time references to Axure types inside this separate type. Main can be JIT-compiled
// and its AssemblyResolve handler installed before the CLR needs any Axure dependency.
internal static class AxureRuntime
{
    [MethodImpl(MethodImplOptions.NoInlining)]
    private static void Initialize(string axureDirectory)
    {
        string existingPath = Environment.GetEnvironmentVariable("PATH") ?? string.Empty;
        Environment.SetEnvironmentVariable("PATH", axureDirectory + Path.PathSeparator + existingPath);

        // Mirrors the desktop shell bootstrap documented by the independent Windows RP9 skill.
        System.Windows.Forms.Application.EnableVisualStyles();
        Axure.Platform.Win32.Direct2d.Dx.Init();
        Axure.Platform.AxPlatform.RegisterPlatformInformation(new Axure.Platform.Win32.W32PlatformInformation());
        Axure.Platform.AxPlatform.RegisterPlatformServiceProvider(new HeadlessPlatformServices());
        object applicationFiles = Axure.Platform.AxPlatform.ApplicationFiles;
        PropertyInfo startupPath = applicationFiles.GetType().GetProperty("StartupPath");
        if (startupPath == null || startupPath.GetSetMethod(true) == null)
            throw new MissingMemberException(applicationFiles.GetType().FullName, "StartupPath");
        startupPath.GetSetMethod(true).Invoke(applicationFiles, new object[] { axureDirectory });
        applicationFiles.GetType().GetMethod("Initialize", BindingFlags.Public | BindingFlags.Instance).Invoke(applicationFiles, null);
        lk.a(new abf());
    }

    [MethodImpl(MethodImplOptions.NoInlining)]
    private static ach OpenDocument(string path)
    {
        ach file = new ach();
        file.b(false);
        string error;
        if (!file.a(path, out error, true, Axure.IO.AccessMode.Read))
        {
            string detail = error;
            file.Dispose();
            throw new InvalidDataException("Axure Load failed: " + detail);
        }
        return file;
    }

    [MethodImpl(MethodImplOptions.NoInlining)]
    private static void WalkSitemap(Axure.DocumentAPI.RPDocument document, IEnumerable<Axure.Document.RPTreeMapNode> nodes)
    {
        if (nodes == null)
            return;
        foreach (Axure.Document.RPTreeMapNode node in nodes)
        {
            if (node.NodeType == Axure.Document.RPTreeMapNodeType.PackageHandle)
            {
                Axure.Document.RPPackageHandle handle = (Axure.Document.RPPackageHandle)node.NodeValue;
                Axure.DocumentAPI.RPPackage package = document.LoadPackage(handle);
                if (package != null)
                {
                    try
                    {
                        Axure.DocumentAPI.RPPage page = package as Axure.DocumentAPI.RPPage;
                        if (page != null)
                        {
                            string pageId = page.PackageHandle.Value.ToString();
                            WindowsWorker.Emit("page", pageId, page.PackageName);
                            foreach (Axure.DocumentAPI.RPWidget widget in page.Diagram.Widgets)
                            {
                                Axure.DocumentAPI.Widgets.RPTextbox textbox = widget as Axure.DocumentAPI.Widgets.RPTextbox;
                                object maxLength = textbox == null ? null : (object)textbox.MaxLength;
                                Axure.Document.RPRectangle rectangle = widget.Rectangle;
                                WindowsWorker.Emit("widget", pageId, widget.GetType().Name, widget.Name,
                                    rectangle.X, rectangle.Y, rectangle.Width, rectangle.Height, maxLength);
                            }
                        }
                    }
                    finally
                    {
                        package.Dispose();
                    }
                }
            }
            WalkSitemap(document, node.ChildNodes);
        }
    }

    [MethodImpl(MethodImplOptions.NoInlining)]
    private static void Inspect(string path)
    {
        using (ach file = OpenDocument(path))
        using (Axure.DocumentAPI.RPDocument document = Axure.DocumentAPI.RPDocument.Load(file))
        {
            WalkSitemap(document, document.Sitemap.RootNodes);
        }
    }

    [MethodImpl(MethodImplOptions.NoInlining)]
    private static void Export(string path, string destination, string[] cssFonts)
    {
        if (cssFonts != null && cssFonts.Length > 0)
            throw new NotSupportedException("The verified Windows RP9 worker does not yet map custom web-font export settings.");
        using (ach file = OpenDocument(path))
        {
            MethodInfo rootGetter = typeof(ach).GetMethods(BindingFlags.Public | BindingFlags.Instance)
                .Single(method => method.Name == "a" && method.ReturnType == typeof(oj) && method.GetParameters().Length == 0);
            oj root = (oj)rootGetter.Invoke(file, null);
            on configuration = new on(root);
            configuration.e(destination);
            Directory.CreateDirectory(destination);
            Axure.Generators.Generators.HtmlPrototypeGenerator generator =
                new Axure.Generators.Generators.HtmlPrototypeGenerator(configuration);
            if (!generator.Generate(file, null, null))
                throw new InvalidOperationException("Axure stopped HTML generation");
        }
        WindowsWorker.Emit("exported", destination);
    }

    [MethodImpl(MethodImplOptions.NoInlining)]
    public static int Run(string command, string[] args)
    {
        string installation = args[3];
        Initialize(installation);
        if (command == "inspect")
        {
            Inspect(args[5]);
            return 0;
        }
        if (command == "export")
        {
            string[] cssFonts = args.Skip(7).ToArray();
            Export(args[5], args[6], cssFonts);
            return 0;
        }
        throw new ArgumentException("Unsupported Windows operation: " + command);
    }
}
