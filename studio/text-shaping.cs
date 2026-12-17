// Windows DirectWrite/WPF text shaper compiled locally via .NET Framework csc.exe.
// Uses C# 5 syntax to remain compatible with C:\Windows\Microsoft.NET\Framework\v4.0.30319\csc.exe.
using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Text;
using System.Web.Script.Serialization;
using System.Windows;
using System.Windows.Markup;
using System.Windows.Media;

internal static class TextShaper
{
    private static readonly JavaScriptSerializer Json = new JavaScriptSerializer();

    private static string ReadFamilyName(IDictionary<XmlLanguage, string> names)
    {
        if (names == null || names.Count == 0) return null;
        string english;
        if (names.TryGetValue(XmlLanguage.GetLanguage("en-US"), out english) && !string.IsNullOrEmpty(english))
        {
            return english;
        }
        foreach (KeyValuePair<XmlLanguage, string> pair in names)
        {
            if (!string.IsNullOrEmpty(pair.Value)) return pair.Value;
        }
        return null;
    }

    private static string GetString(IDictionary<string, object> dict, string key, string fallback)
    {
        object val;
        if (dict != null && dict.TryGetValue(key, out val) && val is string)
        {
            return (string)val;
        }
        return fallback;
    }

    private static double GetDouble(IDictionary<string, object> dict, string key, double fallback)
    {
        object val;
        if (dict != null && dict.TryGetValue(key, out val) && val != null)
        {
            return Convert.ToDouble(val, CultureInfo.InvariantCulture);
        }
        return fallback;
    }

    private static bool GetBool(IDictionary<string, object> dict, string key, bool fallback)
    {
        object val;
        if (dict != null && dict.TryGetValue(key, out val) && val is bool)
        {
            return (bool)val;
        }
        return fallback;
    }

    private static double Measure(Typeface typeface, double size, string text)
    {
        FormattedText formatted = new FormattedText(
            text,
            CultureInfo.InvariantCulture,
            FlowDirection.LeftToRight,
            typeface,
            size,
            Brushes.Black,
            null,
            TextFormattingMode.Ideal);
        return formatted.WidthIncludingTrailingWhitespace;
    }

    private static string Shape(string rawJson)
    {
        IDictionary<string, object> input = Json.Deserialize<Dictionary<string, object>>(rawJson);
        string family = GetString(input, "family", "Microsoft YaHei");
        double size = GetDouble(input, "size", 14.0);
        double weightValue = GetDouble(input, "weight", 400.0);
        bool italic = GetBool(input, "italic", false);
        string filePath = GetString(input, "file", null);
        string text = GetString(input, "text", "");

        bool fileValid = true;
        string fileResolvedFamily = null;
        FontFamily fontFamily = new FontFamily(family);

        if (!string.IsNullOrEmpty(filePath))
        {
            try
            {
                string fullPath = Path.GetFullPath(filePath);
                if (!File.Exists(fullPath))
                {
                    fileValid = false;
                }
                else
                {
                    GlyphTypeface gt = new GlyphTypeface(new Uri(fullPath, UriKind.Absolute));
                    string glyphFamily = ReadFamilyName(gt.FamilyNames);
                    fileValid = !string.IsNullOrEmpty(glyphFamily);
                    if (fileValid)
                    {
                        string dir = Path.GetDirectoryName(fullPath) ?? string.Empty;
                        if (dir.Length > 0 && !dir.EndsWith("\\", StringComparison.Ordinal) && !dir.EndsWith("/", StringComparison.Ordinal))
                        {
                            dir += Path.DirectorySeparatorChar;
                        }
                        Uri baseUri = new Uri(dir, UriKind.Absolute);
                        string targetFamily = string.Equals(glyphFamily, family, StringComparison.OrdinalIgnoreCase)
                            ? glyphFamily : family;
                        fontFamily = new FontFamily(baseUri, "./#" + targetFamily);
                        fileResolvedFamily = glyphFamily;
                    }
                }
            }
            catch
            {
                fileValid = false;
            }
        }

        int openTypeWeight = Math.Max(1, Math.Min(999, (int)Math.Round(weightValue)));
        Typeface typeface = new Typeface(
            fontFamily,
            italic ? FontStyles.Italic : FontStyles.Normal,
            FontWeight.FromOpenTypeWeight(openTypeWeight),
            FontStretches.Normal);

        var prefixes = new Dictionary<string, double>();
        TextElementEnumerator enumerator = StringInfo.GetTextElementEnumerator(text);
        var builder = new StringBuilder();
        int count = 0;
        while (enumerator.MoveNext() && count < 512)
        {
            builder.Append(enumerator.GetTextElement());
            string prefix = builder.ToString();
            prefixes[prefix] = Measure(typeface, size, prefix);
            count++;
        }

        GlyphTypeface resolvedGt;
        bool hasGlyph = typeface.TryGetGlyphTypeface(out resolvedGt);
        double ascent;
        double descent;
        if (hasGlyph && resolvedGt != null)
        {
            ascent = resolvedGt.Baseline * size;
            descent = Math.Max(0.0, (resolvedGt.Height - resolvedGt.Baseline) * size);
        }
        else
        {
            FormattedText sample = new FormattedText(
                text.Length > 0 ? text : "M",
                CultureInfo.InvariantCulture,
                FlowDirection.LeftToRight,
                typeface,
                size,
                Brushes.Black,
                null,
                TextFormattingMode.Ideal);
            ascent = sample.Baseline;
            descent = Math.Max(0.0, sample.Height - sample.Baseline);
        }

        string resolvedFamily = !string.IsNullOrEmpty(fileResolvedFamily)
            ? fileResolvedFamily
            : (hasGlyph && resolvedGt != null ? (ReadFamilyName(resolvedGt.FamilyNames) ?? family) : family);

        var output = new Dictionary<string, object>();
        output["ascent"] = ascent;
        output["descent"] = descent;
        output["fileValid"] = fileValid;
        output["prefixes"] = prefixes;
        output["resolvedFamily"] = resolvedFamily;
        output["width"] = Measure(typeface, size, text);
        return Json.Serialize(output);
    }

    [STAThread]
    public static int Main(string[] args)
    {
        Console.InputEncoding = new UTF8Encoding(false);
        Console.OutputEncoding = new UTF8Encoding(false);
        if (args != null && args.Length > 0 && args[0] == "--stream")
        {
            string line;
            while ((line = Console.ReadLine()) != null)
            {
                string reply;
                try
                {
                    reply = Shape(line);
                }
                catch
                {
                    reply = "null";
                }
                Console.Out.Write(reply + "\n");
                Console.Out.Flush();
            }
            return 0;
        }
        if (args != null && args.Length > 0 && args[0] == "--stdin")
        {
            string payload = Console.In.ReadToEnd();
            Console.Out.Write(Shape(payload));
            Console.Out.Flush();
            return 0;
        }
        if (args == null || args.Length < 1) return 1;
        Console.Out.Write(Shape(args[0]));
        Console.Out.Flush();
        return 0;
    }
}
