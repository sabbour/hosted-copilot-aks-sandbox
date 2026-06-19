using System.Diagnostics;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace SessionProbe;

/// <summary>
/// SessionProbe — a minimal .NET mimic of the GitHub Copilot CLI's remote
/// "cloud" session wire protocol. It exercises the same create → steer → poll
/// handshake the real CLI (RemoteSession) uses against the Kubernetes shim, then
/// dumps the served <c>user.message</c> event and reports whether the CLI would
/// render it as a genuine user bubble.
///
/// Why this exists: <c>copilot --cloud --experimental</c> cannot be driven
/// non-interactively (it requires a TTY and rejects -p/-i), so this harness lets
/// us reproduce and regression-test the user-message render path against ANY
/// environment — AKS, local k3s, or a locally-run shim — without a terminal.
///
/// Render contract (from the CLI bundle's session-events.schema.json,
/// UserMessageEvent / UserMessageData, both additionalProperties:false):
///   • The event MUST carry `parentId` (uuid | null).
///   • `data.source` is a timeline-FILTER marker: any value hides the message
///     from the user. A genuine typed message MUST omit `source` entirely.
///   • `data` may NOT contain `external_id` (not a permitted property).
/// </summary>
internal static class Program
{
    private static async Task<int> Main(string[] args)
    {
        var opts = Options.Parse(args);
        if (opts.ShowHelp)
        {
            Options.PrintUsage();
            return 0;
        }

        var token = opts.Token ?? TryGetGhToken();
        if (string.IsNullOrWhiteSpace(token))
        {
            Console.Error.WriteLine("ERROR: no token. Pass --token <t> or ensure `gh auth token` works.");
            return 2;
        }

        using var http = new HttpClient { Timeout = TimeSpan.FromSeconds(30) };
        http.DefaultRequestHeaders.Add("Authorization", $"Bearer {token.Trim()}");

        var baseUrl = opts.BaseUrl.TrimEnd('/');
        Console.WriteLine($"== SessionProbe ==  base={baseUrl}  transport={(opts.UseRpc ? "rpc(session.send)" : "steer")}");

        // 1. Allocate a task (the CLI POSTs {repositories:[...]} or {compute:{...}}).
        var createBody = new JsonObject { ["repositories"] = new JsonArray() };
        var task = await PostJson(http, $"{baseUrl}/tasks", createBody);
        var taskId = task?["id"]?.GetValue<string>();
        if (string.IsNullOrEmpty(taskId))
        {
            Console.Error.WriteLine("ERROR: task creation returned no id.");
            return 3;
        }
        Console.WriteLine($"task: {taskId}");

        // 2. Send a user message — via REST /steer or RPC session.send.
        var externalId = Guid.NewGuid().ToString();
        if (opts.UseRpc)
        {
            var rpcBody = new JsonObject
            {
                ["rpc_method"] = "session.send",
                ["params"] = new JsonObject { ["content"] = opts.Content, ["external_id"] = externalId },
            };
            await PostJson(http, $"{baseUrl}/tasks/{taskId}/rpc", rpcBody);
        }
        else
        {
            var steerBody = new JsonObject
            {
                ["type"] = "user_message",
                ["content"] = opts.Content,
                ["external_id"] = externalId,
            };
            await PostJson(http, $"{baseUrl}/tasks/{taskId}/steer", steerBody);
        }
        Console.WriteLine($"sent : \"{opts.Content}\"  external_id={externalId}");

        // 3. Poll events until the user.message appears (or timeout).
        JsonNode? userMsg = null;
        JsonArray? events = null;
        var deadline = DateTime.UtcNow.AddSeconds(opts.PollSeconds);
        while (DateTime.UtcNow < deadline)
        {
            await Task.Delay(500);
            var resp = await GetJson(http, $"{baseUrl}/tasks/{taskId}/events");
            events = resp?["events"] as JsonArray;
            if (events is null) continue;
            userMsg = events.FirstOrDefault(e => e?["type"]?.GetValue<string>() == "user.message");
            if (userMsg is not null) break;
        }

        // 4. Report.
        Console.WriteLine("\n=== events (type | parentId | data.source) ===");
        if (events is not null)
        {
            foreach (var e in events)
            {
                var type = e?["type"]?.GetValue<string>() ?? "?";
                var parentId = e is JsonObject eo && eo.ContainsKey("parentId")
                    ? (eo["parentId"] is null ? "null" : eo["parentId"]!.GetValue<string>())
                    : "<<ABSENT>>";
                var data = e?["data"] as JsonObject;
                var source = data is not null && data.ContainsKey("source")
                    ? data["source"]?.GetValue<string>() ?? "null"
                    : "<<absent>>";
                Console.WriteLine($"{type,-20} parentId={parentId,-28} source={source}");
            }
        }

        if (userMsg is null)
        {
            Console.WriteLine("\n!!! NO user.message served within timeout !!!");
            return 4;
        }

        Console.WriteLine("\n=== user.message raw JSON ===");
        Console.WriteLine(userMsg.ToJsonString(new JsonSerializerOptions { WriteIndented = true }));

        var umObj = (JsonObject)userMsg;
        var umData = umObj["data"] as JsonObject ?? new JsonObject();
        var hasSource = umData.ContainsKey("source");
        var hasParent = umObj.ContainsKey("parentId");
        var hasExtId = umData.ContainsKey("external_id");

        Console.WriteLine("\n=== render verdict ===");
        Console.WriteLine($"source present      : {hasSource}  (must be False to render as a user bubble)");
        Console.WriteLine($"parentId present    : {hasParent}  (schema-required)");
        Console.WriteLine($"external_id present : {hasExtId}  (must be False — illegal under additionalProperties:false)");

        var pass = !hasSource && hasParent && !hasExtId;
        Console.WriteLine(pass
            ? "\n>>> PASS: schema-valid genuine user message — the CLI will render it as a user bubble."
            : "\n>>> FAIL: malformed user.message — the CLI will NOT render it as a user bubble.");
        return pass ? 0 : 1;
    }

    private static async Task<JsonNode?> PostJson(HttpClient http, string url, JsonObject body)
    {
        using var content = new StringContent(body.ToJsonString(), Encoding.UTF8, "application/json");
        using var res = await http.PostAsync(url, content);
        var text = await res.Content.ReadAsStringAsync();
        if (!res.IsSuccessStatusCode)
            throw new HttpRequestException($"POST {url} → {(int)res.StatusCode}: {text}");
        return string.IsNullOrWhiteSpace(text) ? null : JsonNode.Parse(text);
    }

    private static async Task<JsonNode?> GetJson(HttpClient http, string url)
    {
        using var res = await http.GetAsync(url);
        var text = await res.Content.ReadAsStringAsync();
        if (!res.IsSuccessStatusCode)
            throw new HttpRequestException($"GET {url} → {(int)res.StatusCode}: {text}");
        return string.IsNullOrWhiteSpace(text) ? null : JsonNode.Parse(text);
    }

    private static string? TryGetGhToken()
    {
        try
        {
            var psi = new ProcessStartInfo("gh", "auth token")
            {
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                UseShellExecute = false,
                CreateNoWindow = true,
            };
            using var proc = Process.Start(psi);
            if (proc is null) return null;
            var outText = proc.StandardOutput.ReadToEnd();
            proc.WaitForExit(10_000);
            return proc.ExitCode == 0 ? outText.Trim() : null;
        }
        catch
        {
            return null;
        }
    }
}

internal sealed class Options
{
    public string BaseUrl { get; private set; } =
        "https://copilot.6a344594c5294000015746cc.westus2.staging.aksapp.io/agents";
    public string? Token { get; private set; }
    public string Content { get; private set; } = "Hello from SessionProbe";
    public int PollSeconds { get; private set; } = 8;
    public bool UseRpc { get; private set; }
    public bool ShowHelp { get; private set; }

    public static Options Parse(string[] args)
    {
        var o = new Options();
        for (var i = 0; i < args.Length; i++)
        {
            switch (args[i])
            {
                case "--base": o.BaseUrl = args[++i]; break;
                case "--token": o.Token = args[++i]; break;
                case "--content": o.Content = args[++i]; break;
                case "--poll-seconds": o.PollSeconds = int.Parse(args[++i]); break;
                case "--rpc": o.UseRpc = true; break;
                case "-h" or "--help": o.ShowHelp = true; break;
            }
        }
        return o;
    }

    public static void PrintUsage()
    {
        Console.WriteLine(
            """
            SessionProbe — mimic the Copilot CLI cloud-session wire flow against the shim.

            Usage:
              dotnet run -- [options]

            Options:
              --base <url>          Shim base (CLI's COPILOT_MC_BASE_URL, ends in /agents).
                                    Default: the AKS managed-domain endpoint.
              --token <token>       GitHub token. Default: `gh auth token`.
              --content <text>      Message to send. Default: "Hello from SessionProbe".
              --poll-seconds <n>    How long to poll for the echoed user.message. Default: 8.
              --rpc                 Use RPC session.send instead of REST /steer.
              -h, --help            Show this help.

            Examples:
              # AKS (default endpoint)
              dotnet run

              # Local k3s / port-forwarded shim
              dotnet run -- --base http://localhost:8080/agents

              # Exercise the RPC path
              dotnet run -- --rpc
            """);
    }
}
