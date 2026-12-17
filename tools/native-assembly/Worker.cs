// Compiled locally against the installed runtime. No Axure binary is a build input.
// The source deliberately uses C# 5 syntax so both Roslyn (-langversion:5) and
// Windows .NET Framework csc.exe compile the exact same file.
using System;
using System.Collections;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Runtime.CompilerServices;
#if !WIN32
using System.Runtime.InteropServices;
#endif
using System.Text;

internal static class Worker
{
    internal const BindingFlags All = BindingFlags.Public | BindingFlags.NonPublic |
        BindingFlags.Static | BindingFlags.Instance;
    private const string Objects = "Axure.DocumentModel.Objects.";
    private static string installationDirectory;
    internal static Assembly app;
    internal static bool rp11;

    private static readonly string[] WindowsManagedDlls = new string[]
    {
        "Client.Win32.dll",
        "Core.dll",
        "Platform.dll",
        "Platform.Win32.dll",
        "Model.dll",
        "AxDoc.dll",
        "Generators.dll",
        "Component.dll",
        "StringFunctionsParser.dll",
        "StringFunctions.dll"
    };

    // Mono emits its own stdout banner. A framed line distinguishes results from runtime logs.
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

    private static string ProcessArchitectureName()
    {
#if WIN32
        return IntPtr.Size == 4 ? "X86" : "X64";
#else
        return RuntimeInformation.ProcessArchitecture.ToString();
#endif
    }

    private static Assembly[] LoadedAxureAssemblies()
    {
#if WIN32
        var assemblies = new List<Assembly>();
        var seen = new HashSet<string>(StringComparer.Ordinal);
        if (app != null && seen.Add(app.FullName))
        {
            assemblies.Add(app);
        }
        for (int i = 0; i < WindowsManagedDlls.Length; i++)
        {
            string candidate = Path.Combine(installationDirectory, WindowsManagedDlls[i]);
            if (!File.Exists(candidate)) continue;
            try
            {
                Assembly loaded = Assembly.LoadFrom(candidate);
                if (loaded != null && seen.Add(loaded.FullName))
                {
                    assemblies.Add(loaded);
                }
            }
            catch
            {
            }
        }
        return assemblies.ToArray();
#else
        return new Assembly[] { app };
#endif
    }

    private static Type[] SafeGetTypes(Assembly assembly)
    {
        try
        {
            return assembly.GetTypes();
        }
        catch (ReflectionTypeLoadException error)
        {
            return error.Types.Where(delegate(Type t) { return t != null; }).ToArray();
        }
    }

    private static Type FindType(string name, bool throwOnError)
    {
        Type found = app.GetType(name, false);
        if (found != null) return found;
        Assembly[] assemblies = LoadedAxureAssemblies();
        for (int i = 0; i < assemblies.Length; i++)
        {
            found = assemblies[i].GetType(name, false);
            if (found != null) return found;
        }
        found = Type.GetType(name, false);
        if (found != null) return found;
        if (throwOnError)
        {
            throw new TypeLoadException("Could not load type '" + name + "' from assembly '" + app.FullName + "'.");
        }
        return null;
    }

    private static Type FindType(string name)
    {
        return FindType(name, true);
    }

    private static void Members(string name)
    {
        Type type = FindType(name);
        Emit("type", type.FullName, type.BaseType != null ? type.BaseType.FullName : null);
        foreach (var member in type.GetMembers(All | BindingFlags.DeclaredOnly)
            .OrderBy(delegate(MemberInfo member) { return member.Name; }, StringComparer.Ordinal)
            .ThenBy(delegate(MemberInfo member) { return member.MetadataToken; }))
        {
            Emit("member", member.MemberType, member.Name, member.ToString());
        }
        if (type.IsEnum)
        {
            foreach (string value in Enum.GetNames(type))
            {
                Emit("enum", value, Convert.ToInt64(Enum.Parse(type, value), CultureInfo.InvariantCulture));
            }
        }
    }

    private static void Catalog()
    {
        var seen = new HashSet<string>(StringComparer.Ordinal);
        var types = new List<Type>();
        Assembly[] assemblies = LoadedAxureAssemblies();
        for (int i = 0; i < assemblies.Length; i++)
        {
            Type[] asmTypes = SafeGetTypes(assemblies[i]);
            for (int j = 0; j < asmTypes.Length; j++)
            {
                Type t = asmTypes[j];
                if (t == null || t.IsNested || t.FullName == null) continue;
                if ((t.FullName.StartsWith(Objects, StringComparison.Ordinal) ||
                     t.FullName.StartsWith("Axure.DocumentModel.Interaction.", StringComparison.Ordinal) ||
                     t.FullName.StartsWith("Axure.DocumentModel.Expressions.", StringComparison.Ordinal)) &&
                    seen.Add(t.FullName))
                {
                    types.Add(t);
                }
            }
        }
        foreach (Type type in types.OrderBy(delegate(Type t) { return t.FullName; }, StringComparer.Ordinal))
        {
            Emit("type", type.FullName, type.BaseType != null ? type.BaseType.FullName : null);
        }
        if (FindType("Axure.Constants.IxEventType", false) != null)
        {
            Members("Axure.Constants.IxEventType");
        }
    }

    private static void RunDaemon()
    {
        Emit("ready");
        string line;
        while ((line = Console.ReadLine()) != null)
        {
            if (line.Length == 0) continue;
            if (line == "quit") break;
            string[] parts = line.Split('\t');
            string op = parts[0];
            string[] reqArgs = parts.Skip(1).Select(delegate(string s)
            {
                return Encoding.UTF8.GetString(Convert.FromBase64String(s));
            }).ToArray();
            object reqScope = HostAdapter.BeginRequestScope();
            try
            {
                HostAdapter.RunSessionCommand(op, reqArgs);
                Emit("done", "ok");
            }
            catch (Exception error)
            {
                Emit("done", "err", error.ToString());
            }
            finally
            {
                HostAdapter.EndRequestScope(reqScope);
                Console.Out.Flush();
            }
        }
    }

    public static int Main(string[] args)
    {
        try
        {
            if (args == null || args.Length < 5)
            {
                throw new ArgumentException("Worker requires: entry assemblyMvid command resourcesDir scratchDir [operation args]");
            }
            installationDirectory = Path.GetDirectoryName(Path.GetFullPath(args[0]));
            AppDomain.CurrentDomain.AssemblyResolve += ResolveDependency;

            app = Assembly.LoadFrom(args[0]);
            rp11 = app.GetName().Version.Major == 11;
            if (!string.Equals(app.ManifestModule.ModuleVersionId.ToString(), args[1], StringComparison.OrdinalIgnoreCase))
            {
                throw new InvalidDataException("Axure module identity changed");
            }
            Emit("identity", app.GetName().Version, app.ManifestModule.ModuleVersionId,
                ProcessArchitectureName(), Environment.Version);

            string command = args[2];
            switch (command)
            {
                case "probe":
                    return 0;
                case "members":
                    if (args.Length < 6) throw new ArgumentException("members requires a managed type name");
                    Members(args[5]);
                    return 0;
                case "catalog":
                    Catalog();
                    return 0;
            }

            object rootScope = HostAdapter.Initialize(args[3], args[4]);
            if (command == "daemon")
            {
                RunDaemon();
                GC.KeepAlive(rootScope);
                Environment.Exit(0);
                return 0;
            }
            HostAdapter.RunOneShot(command, args);
            GC.KeepAlive(rootScope);
            return 0;
        }
        catch (Exception error)
        {
            Console.Error.WriteLine(error);
            return 1;
        }
    }
}

#if WIN32
// WxPlatformServices.OpenPrototype launches the user's browser. The bridge only writes files and
// performs its own explicit browser verification later, so suppress that desktop side effect.
internal sealed class HeadlessPlatformServices : Axure.Platform.Win32.WxPlatformServices
{
    public override void OpenPrototype(string url, Axure.Platform.Browser browser)
    {
    }
}

// Keep all compile-time references to Axure types inside this separate type. Worker.Main can be
// JIT-compiled and its AssemblyResolve handler installed before the CLR needs any Axure dependency.
internal static class HostAdapter
{
    [MethodImpl(MethodImplOptions.NoInlining)]
    public static object Initialize(string resourcesDirectory, string temporaryDirectory)
    {
        string existingPath = Environment.GetEnvironmentVariable("PATH") ?? string.Empty;
        Environment.SetEnvironmentVariable("PATH", resourcesDirectory + Path.PathSeparator + existingPath);

        // Mirrors the desktop shell bootstrap verified on Windows RP9 9.0.0.3665.
        System.Windows.Forms.Application.EnableVisualStyles();
        Axure.Platform.Win32.Direct2d.Dx.Init();
        Axure.Platform.AxPlatform.RegisterPlatformInformation(new Axure.Platform.Win32.W32PlatformInformation());
        Axure.Platform.AxPlatform.RegisterPlatformServiceProvider(new HeadlessPlatformServices());
        object applicationFiles = Axure.Platform.AxPlatform.ApplicationFiles;
        PropertyInfo startupPath = applicationFiles.GetType().GetProperty("StartupPath");
        if (startupPath == null || startupPath.GetSetMethod(true) == null)
        {
            throw new MissingMemberException(applicationFiles.GetType().FullName, "StartupPath");
        }
        startupPath.GetSetMethod(true).Invoke(applicationFiles, new object[] { resourcesDirectory });
        applicationFiles.GetType().GetMethod("Initialize", BindingFlags.Public | BindingFlags.Instance).Invoke(applicationFiles, null);
        lk.a(new abf());
        return null;
    }

    [MethodImpl(MethodImplOptions.NoInlining)]
    public static object BeginRequestScope()
    {
        return null;
    }

    [MethodImpl(MethodImplOptions.NoInlining)]
    public static void EndRequestScope(object scope)
    {
    }

    [MethodImpl(MethodImplOptions.NoInlining)]
    private static ach OpenDocument(string path)
    {
        ach file = new ach();
        try
        {
            file.b(false);
            string error;
            if (!file.a(path, out error, true, Axure.IO.AccessMode.Read))
            {
                throw new InvalidDataException("Axure Load failed: " + error);
            }
            return file;
        }
        catch
        {
            file.Dispose();
            throw;
        }
    }

    [MethodImpl(MethodImplOptions.NoInlining)]
    private static void WalkSitemap(Axure.DocumentAPI.RPDocument document, IEnumerable<Axure.Document.RPTreeMapNode> nodes)
    {
        if (nodes == null) return;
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
                            Worker.Emit("page", pageId, page.PackageName);
                            foreach (Axure.DocumentAPI.RPWidget widget in page.Diagram.Widgets)
                            {
                                Axure.DocumentAPI.Widgets.RPTextbox textbox = widget as Axure.DocumentAPI.Widgets.RPTextbox;
                                object maxLength = textbox == null ? null : (object)textbox.MaxLength;
                                Axure.Document.RPRectangle rectangle = widget.Rectangle;
                                Worker.Emit("widget", pageId, widget.GetType().Name, widget.Name,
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
    private static void ConfigureWebFonts(on configuration, oj root, string[] cssFonts)
    {
        if (cssFonts == null || cssFonts.Length == 0)
        {
            return;
        }
        // Windows RP9 9.0.0.3665 Model.dll IL bindings:
        // on.c() -> List<c0>, on.a(List<c0>), c0(ra, string name), c0.b(bool FontFace), c0.a(string Text).
        MethodInfo listGetter = typeof(on).GetMethods(Worker.All).Single(delegate(MethodInfo method)
        {
            return method.Name == "c"
                && method.GetParameters().Length == 0
                && method.ReturnType.IsGenericType
                && method.ReturnType.GetGenericTypeDefinition() == typeof(List<>)
                && method.ReturnType.GetGenericArguments()[0].Name == "c0";
        });
        Type listType = listGetter.ReturnType;
        Type webFontType = listType.GetGenericArguments()[0];
        MethodInfo listSetter = typeof(on).GetMethods(Worker.All).Single(delegate(MethodInfo method)
        {
            ParameterInfo[] parameters = method.GetParameters();
            return method.Name == "a"
                && parameters.Length == 1
                && parameters[0].ParameterType == listType;
        });
        ConstructorInfo webFontCtor = webFontType.GetConstructors(Worker.All).Single(delegate(ConstructorInfo ctor)
        {
            ParameterInfo[] parameters = ctor.GetParameters();
            return parameters.Length == 2 && parameters[1].ParameterType == typeof(string);
        });
        object owner = webFontCtor.GetParameters()[0].ParameterType.IsAssignableFrom(typeof(on))
            ? (object)configuration
            : (object)root;
        MethodInfo setFontFace = webFontType.GetMethods(Worker.All).Single(delegate(MethodInfo method)
        {
            ParameterInfo[] parameters = method.GetParameters();
            return method.Name == "b"
                && method.ReturnType == typeof(void)
                && parameters.Length == 1
                && parameters[0].ParameterType == typeof(bool);
        });
        MethodInfo setText = webFontType.GetMethods(Worker.All).Single(delegate(MethodInfo method)
        {
            ParameterInfo[] parameters = method.GetParameters();
            return method.Name == "a"
                && method.ReturnType == typeof(void)
                && parameters.Length == 1
                && parameters[0].ParameterType == typeof(string);
        });
        IList fonts = (IList)listGetter.Invoke(configuration, null) ?? (IList)Activator.CreateInstance(listType);
        for (int i = 0; i < cssFonts.Length; i++)
        {
            object webFont = webFontCtor.Invoke(new object[] { owner, "RP1 font " + (i + 1) });
            setFontFace.Invoke(webFont, new object[] { true });
            setText.Invoke(webFont, new object[] { cssFonts[i] });
            fonts.Add(webFont);
        }
        listSetter.Invoke(configuration, new object[] { fonts });
    }

    [MethodImpl(MethodImplOptions.NoInlining)]
    private static void Export(string path, string destination, string[] cssFonts)
    {
        using (ach file = OpenDocument(path))
        {
            MethodInfo rootGetter = typeof(ach).GetMethods(BindingFlags.Public | BindingFlags.Instance)
                .Single(delegate(MethodInfo method)
                {
                    return method.Name == "a" && method.ReturnType == typeof(oj) && method.GetParameters().Length == 0;
                });
            oj root = (oj)rootGetter.Invoke(file, null);
            on configuration = new on(root);
            try
            {
                configuration.e(destination);
                ConfigureWebFonts(configuration, root, cssFonts);
                Directory.CreateDirectory(destination);
                Axure.Generators.Generators.HtmlPrototypeGenerator generator =
                    new Axure.Generators.Generators.HtmlPrototypeGenerator(configuration);
                if (!generator.Generate(file, null, null))
                {
                    throw new InvalidOperationException("Axure stopped HTML generation");
                }
            }
            finally
            {
                IDisposable configDisposable = configuration as IDisposable;
                if (configDisposable != null) configDisposable.Dispose();
            }
        }
        Worker.Emit("exported", destination);
    }

    [MethodImpl(MethodImplOptions.NoInlining)]
    public static void RunSessionCommand(string op, string[] reqArgs)
    {
        switch (op)
        {
            case "inspect":
                Inspect(reqArgs[0]);
                break;
            case "export":
                Export(reqArgs[0], reqArgs[1], reqArgs.Skip(2).ToArray());
                break;
            default:
                throw new ArgumentException("Unsupported Windows daemon operation: " + op);
        }
    }

    [MethodImpl(MethodImplOptions.NoInlining)]
    public static void RunOneShot(string command, string[] args)
    {
        switch (command)
        {
            case "inspect":
                Inspect(args[5]);
                break;
            case "export":
                Export(args[5], args[6], args.Skip(7).ToArray());
                break;
            default:
                throw new ArgumentException("Unsupported Windows operation: " + command);
        }
    }
}
#else
internal static class HostAdapter
{
    private const string Objects = "Axure.DocumentModel.Objects.";

    // RP 9 and RP 11 intentionally have separate, build-qualified symbol bindings.
    private static string Pick(string nine, string eleven)
    {
        return Worker.rp11 ? eleven : nine;
    }

    private static Type TypeOf(string name)
    {
        return Worker.app.GetType(name, true);
    }

    private static object Construct(string name, params object[] args)
    {
        return Activator.CreateInstance(TypeOf(name), Worker.All & ~BindingFlags.Static, null, args, CultureInfo.InvariantCulture);
    }

    private static PropertyInfo Property(object owner, string name)
    {
        PropertyInfo prop = owner.GetType().GetProperty(name, Worker.All);
        if (prop == null) throw new MissingMemberException(owner.GetType().FullName, name);
        return prop;
    }

    private static object Get(object owner, string name)
    {
        return Property(owner, name).GetValue(owner);
    }

    private static void Set(object owner, string name, object value)
    {
        Property(owner, name).SetValue(owner, value);
    }

    private static object Call(object owner, string name, params object[] args)
    {
        Type type = owner as Type ?? owner.GetType();
        MethodInfo[] matches = type.GetMethods(Worker.All).Where(delegate(MethodInfo method)
        {
            return method.Name == name && method.GetParameters().Length == args.Length;
        }).ToArray();
        if (matches.Length != 1)
        {
            throw new MissingMethodException(type.FullName, name + "/" + args.Length);
        }
        return matches[0].Invoke(owner is Type ? null : owner, args);
    }

    [DllImport("/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation")]
    private static extern IntPtr CFURLCreateFromFileSystemRepresentation(
        IntPtr allocator, byte[] path, IntPtr length, byte isDirectory);

    [DllImport("/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation")]
    private static extern void CFRelease(IntPtr value);

    [DllImport("/System/Library/Frameworks/CoreText.framework/CoreText")]
    private static extern byte CTFontManagerRegisterFontsForURL(IntPtr url, uint scope, IntPtr error);

    private static void LoadThemeFonts(string resources)
    {
        string family = Pick("NunitoSans", "Inter");
        string[] files = Directory.GetFiles(Path.Combine(resources, "Fonts"), family + "-*.ttf");
        if (files.Length == 0)
        {
            throw new FileNotFoundException("Missing Axure theme fonts: " + family);
        }
        foreach (string path in files)
        {
            byte[] bytes = Encoding.UTF8.GetBytes(path);
            IntPtr url = CFURLCreateFromFileSystemRepresentation(
                IntPtr.Zero, bytes, (IntPtr)bytes.Length, 0);
            if (url == IntPtr.Zero)
            {
                throw new IOException("Could not create font URL: " + path);
            }
            try
            {
                // kCTFontManagerScopeProcess. AppKit checks the font when its theme is created.
                CTFontManagerRegisterFontsForURL(url, 1, IntPtr.Zero);
            }
            finally
            {
                CFRelease(url);
            }
        }
    }

    public static object Initialize(string resources, string temporaryDirectory)
    {
        Type platform = TypeOf(Pick("ECMA.XCMk", "fApN.VApf"));
        TypeOf("MObjc.Registrar").GetProperty("CanInit", Worker.All).SetValue(null, true);
        object pool = Call(TypeOf("MCocoa.NSAutoreleasePool"), "Create");
        Call(TypeOf("MCocoa.NSApplication"), "sharedApplication");
        LoadThemeFonts(resources);
        Call(platform, Pick("sCMc", "sApo"), Construct("Axure.Platform.Mac.MXPlatformInformation"));
        Call(platform, Pick("gCML", "kAps"), Construct("Axure.Platform.Mac.MXPlatformServices"));
        object files = Call(platform, Pick("NCKY", "IApG"));
        Call(files, Pick("SIG1", "lAfu"), resources);
        // Own the worker's temporary files without initializing the desktop's cleanup routines.
        TypeOf(Pick("sIGo.BIGr", "QAf5.TAf0"))
            .GetMethod(Pick("UIGW", "aAf9"), Worker.All).Invoke(files, new object[] { temporaryDirectory });
        Call(TypeOf(Pick("bn8.VnP", "uek.Mey")), Pick("cnY", "feq"));
        return pool;
    }

    public static object BeginRequestScope()
    {
        return Call(TypeOf("MCocoa.NSAutoreleasePool"), "Create");
    }

    public static void EndRequestScope(object scope)
    {
        GC.KeepAlive(scope);
        IDisposable disp = scope as IDisposable;
        if (disp != null) disp.Dispose();
    }

    private static object Document(object file)
    {
        return Call(file, Pick("UOpj", "sIeN"));
    }

    private static object Sitemap(object file)
    {
        return Get(Document(file), "Sitemap");
    }

    private static void Load(object file, string path)
    {
        object mode = Enum.Parse(TypeOf("Axure.IO.AccessMode"), "Read");
        object[] args = Worker.rp11 ? new object[] { path, null, false, mode }
            : new object[] { path, null, false, mode, false };
        if (!(bool)Call(file, "Load", args))
        {
            throw new InvalidDataException("Axure Load failed: " + args[1]);
        }
    }

    private static void Save(object file, object page, string path)
    {
        Call(file, Pick("YOuN", "pIAO"), page, null);
        Call(file, Pick("UOux", "JIAU"));
        Call(file, Pick("oOun", "oIAl"), path, false);
    }

    private static void Create(object file, string path, int? maxLength, string secondPath, int? secondMaxLength)
    {
        object standard = Enum.Parse(TypeOf("Axure.Platform.ObjectPersistanceContext.DesignDocumentType"), "Standard");
        Call(TypeOf(Pick("vOOd.COOE", "WbM3.RbM7")), Pick("gOOB", "VbMz"), file, standard, null);
        object sitemap = Sitemap(file);
        object first = ((IEnumerable)Get(Get(sitemap, "Tree"), "Children")).Cast<object>().Single();
        object id = Call(sitemap, Pick("jODm", "nbG8"), first);
        object page = Construct(Pick("rOsF.JOs9", "MbRv.CbRj"), Document(file), null);
        using ((IDisposable)page)
        {
            Call(page, Pick("snU4", "bV6k"), id);
            object widget = null;
            if (maxLength.HasValue)
            {
                widget = Construct(Objects + "TextBox", page);
                Set(widget, "Name", "Native input");
                Set(widget, "Text", "");
                object rect = Construct(Get(widget, "Rect").GetType().FullName, 20.0, 20.0, 220.0, 32.0);
                Call(widget, Pick("NOvd", "FbsR"), rect, false);
                Set(widget, "MaxLength", maxLength.Value);
                Call(Get(page, "DiagramObjects"), "Add", widget);
            }
            Save(file, page, path);
            if (secondPath != null)
            {
                Set(widget, "MaxLength", secondMaxLength.Value);
                Save(file, page, secondPath);
            }
        }
    }

    private static void Inspect(object file)
    {
        var ids = (IEnumerable)Call(Sitemap(file), Pick("DODD", "rbG1"));
        foreach (object id in ids)
        {
            object page;
            try
            {
                page = Call(file, Pick("GOub", "gIAd"), id, true, null, Guid.Empty, null);
            }
            catch (TargetInvocationException error)
            {
                if (error.InnerException != null)
                {
                    throw new InvalidDataException("Axure could not deserialize page " + id, error.InnerException);
                }
                throw;
            }
            if (page == null)
            {
                throw new InvalidDataException("Missing page object: " + id);
            }
            using ((IDisposable)page)
            {
                Worker.Emit("page", id, Get(page, "Name"));
                foreach (object widget in (IEnumerable)Get(page, "DiagramObjects"))
                {
                    object maxLength = widget.GetType().FullName == Objects + "TextBox"
                        ? Get(widget, "MaxLength") : null;
                    Worker.Emit("widget", id, widget.GetType().Name, Get(widget, "Name"),
                        Get(widget, "X"), Get(widget, "Y"), Get(widget, "Width"), Get(widget, "Height"), maxLength);
                }
            }
        }
    }

    private static void Export(object file, string destination, string[] cssFonts)
    {
        var doc = Document(file);
        var config = Construct(Pick("lOc0.fOcS", "UIGf.dIGM"), doc);
        using ((IDisposable)config)
        {
            Call(config, Pick("EOco", "qIGp"), destination);
            if (cssFonts.Length > 0)
            {
                var fonts = (IList)Call(config, Pick("NO3P", "LI7J"));
                for (int i = 0; i < cssFonts.Length; i++)
                {
                    object webFont = Construct(Pick("lOJc.wOJA", "kbtK.qbtg"), config, "RP1 font " + (i + 1));
                    Set(webFont, "FontFace", true);
                    Set(webFont, "Text", cssFonts[i]);
                    fonts.Add(webFont);
                }
                Call(config, Pick("sO38", "CI7O"), fonts);
            }
            object generator = Construct(Pick("IFrW.pFr1", "SiGn.WiGF"), config);
            object styles = Get(doc, "StyleSheet");

            // Invoke the local HTML write pipeline below the method that opens a browser.
            Call(generator, Pick("sFrz", "Eitx"));
            Call(generator, Pick("sFoH", "Ditq"), styles);
            Call(generator, Pick("fFoj", "Hity"), doc);
            using ((IDisposable)Call(generator, Pick("mFrB", "Aitc")))
            {
                using ((IDisposable)Call(file, Pick("GOuU", "IIAp"), true))
                {
                    if (!(bool)Call(generator, Pick("VFr7", "fitC"), file, null, null, null))
                    {
                        throw new InvalidOperationException("Axure stopped HTML generation");
                    }
                }
                Call(generator, Pick("nFoY", "Jitp"), styles);
            }
        }
    }

    public static void RunSessionCommand(string op, string[] reqArgs)
    {
        object file = Construct(Pick("XOgG.xOgB", "zIIT.III9"));
        using ((IDisposable)file)
        {
            switch (op)
            {
                case "create":
                    Create(file, reqArgs[0], reqArgs.Length >= 2 ? (int?)int.Parse(reqArgs[1], CultureInfo.InvariantCulture)
                        : null, null, null);
                    break;
                case "inspect":
                    Load(file, reqArgs[0]);
                    Inspect(file);
                    break;
                case "export":
                    Load(file, reqArgs[0]);
                    Export(file, reqArgs[1], reqArgs.Skip(2).ToArray());
                    break;
                default:
                    throw new ArgumentException("Unsupported daemon operation: " + op);
            }
        }
    }

    public static void RunOneShot(string command, string[] args)
    {
        object file = Construct(Pick("XOgG.xOgB", "zIIT.III9"));
        using ((IDisposable)file)
        {
            switch (command)
            {
                case "create":
                    Create(file, args[5], args.Length == 7 ? (int?)int.Parse(args[6], CultureInfo.InvariantCulture)
                        : null, null, null);
                    break;
                case "pair":
                    Create(file, args[5], int.Parse(args[6], CultureInfo.InvariantCulture), args[7],
                        int.Parse(args[8], CultureInfo.InvariantCulture));
                    break;
                case "inspect":
                    Load(file, args[5]);
                    Inspect(file);
                    break;
                case "export":
                    Load(file, args[5]);
                    Export(file, args[6], args.Skip(7).ToArray());
                    break;
                default:
                    throw new ArgumentException("Unsupported operation: " + command);
            }
        }
    }
}
#endif
