using System.Text.Json.Nodes;
using ErrTap;
using Microsoft.Extensions.Logging;
using Serilog.Configuration;
using Serilog.Core;
using Serilog.Debugging;
using Serilog.Events;

namespace Serilog
{
    public static class ErrTapSinkExtensions
    {
        /// <summary>
        /// Send Serilog events to ErrTap. Start ErrTap first, with <c>AddErrTap</c> or <c>ErrTap.Init</c>.
        /// </summary>
        /// <param name="minimumIssueLevel">Events from this level up create issues.</param>
        /// <param name="minimumLogLevel">Events from this level up are also sent to Logs. Off by default because each one uses log quota.</param>
        public static LoggerConfiguration ErrTap(this LoggerSinkConfiguration sinks,
            LogEventLevel minimumIssueLevel = LogEventLevel.Error, LogEventLevel? minimumLogLevel = null) =>
            sinks.Sink(new ErrTapSink(minimumIssueLevel, minimumLogLevel), (LogEventLevel)Math.Min((int)minimumIssueLevel, (int)(minimumLogLevel ?? minimumIssueLevel)));
    }
}

namespace ErrTap
{
    internal sealed class ErrTapSink(LogEventLevel minimumIssueLevel, LogEventLevel? minimumLogLevel) : ILogEventSink
    {
        private int _warned;

        public void Emit(LogEvent logEvent)
        {
            if (ErrTap.Client is not { } client)
            {
                if (Interlocked.Exchange(ref _warned, 1) == 0)
                    SelfLog.WriteLine("ErrTap isn't started, so events are dropped. Call AddErrTap or ErrTap.Init first.");
                return;
            }
            var properties = new Dictionary<string, object?>();
            string? logger = null;
            foreach (var (name, value) in logEvent.Properties)
            {
                if (name == Constants.SourceContextPropertyName && value is ScalarValue { Value: string source }) logger = source;
                else properties[name] = value is ScalarValue scalar ? scalar.Value : ToJson(value);
            }
            client.CaptureLogEvent(new ErrTapLogEvent
            {
                Level = Level(logEvent.Level),
                Logger = logger,
                Message = logEvent.RenderMessage(),
                Template = logEvent.MessageTemplate.Text,
                Properties = properties,
                Exception = logEvent.Exception,
            }, minimumLogLevel is { } level ? Level(level) : LogLevel.None, Level(minimumIssueLevel), source: "Serilog");
        }

        // Verbose to Fatal and Trace to Critical are the same six steps.
        private static LogLevel Level(LogEventLevel level) => (LogLevel)(int)level;

        // Serilog already limited the depth and copied the values. Keeping the keys lets ErrTap mask secrets.
        private static JsonNode? ToJson(LogEventPropertyValue value) => value switch
        {
            StructureValue s => new JsonObject(s.Properties.DistinctBy(p => p.Name).Select(p => KeyValuePair.Create(p.Name, ToJson(p.Value)))),
            DictionaryValue d => new JsonObject(d.Elements.DistinctBy(e => $"{e.Key.Value}").Select(e => KeyValuePair.Create($"{e.Key.Value}", ToJson(e.Value)))),
            SequenceValue s => new JsonArray(s.Elements.Select(ToJson).ToArray()),
            ScalarValue { Value: null } => null,
            ScalarValue { Value: bool b } => b,
            ScalarValue { Value: int i } => i,
            ScalarValue { Value: long l } => l,
            ScalarValue { Value: decimal m } => m,
            ScalarValue { Value: var other } => Convert.ToString(other, System.Globalization.CultureInfo.InvariantCulture),
            _ => value.ToString(),
        };
    }
}
