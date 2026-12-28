using System.Data.Common;
using System.Text.RegularExpressions;
using ErrTap;
using Microsoft.EntityFrameworkCore.Diagnostics;

namespace Microsoft.EntityFrameworkCore
{
    public static class ErrTapDbContextOptionsExtensions
    {
        /// <summary>Time this context's database commands in ErrTap. Failed commands are always recorded.</summary>
        /// <param name="slowerThan">
        /// Record commands that take at least this long. The default is 100 ms, because each one uses a log event.
        /// Use <see cref="TimeSpan.Zero"/> to record every command.
        /// </param>
        public static DbContextOptionsBuilder AddErrTap(this DbContextOptionsBuilder options, TimeSpan? slowerThan = null) =>
            options.AddInterceptors(new ErrTapCommandInterceptor(slowerThan ?? TimeSpan.FromMilliseconds(100)));

        /// <inheritdoc cref="AddErrTap(DbContextOptionsBuilder, TimeSpan?)"/>
        public static DbContextOptionsBuilder<TContext> AddErrTap<TContext>(this DbContextOptionsBuilder<TContext> options, TimeSpan? slowerThan = null)
            where TContext : DbContext =>
            (DbContextOptionsBuilder<TContext>)AddErrTap((DbContextOptionsBuilder)options, slowerThan);
    }
}

namespace ErrTap
{
    internal sealed partial class ErrTapCommandInterceptor(TimeSpan slowerThan) : DbCommandInterceptor
    {
        public override DbDataReader ReaderExecuted(DbCommand command, CommandExecutedEventData e, DbDataReader result)
        { Record(command, e.Duration); return result; }
        public override ValueTask<DbDataReader> ReaderExecutedAsync(DbCommand command, CommandExecutedEventData e, DbDataReader result, CancellationToken cancellationToken = default)
        { Record(command, e.Duration); return new(result); }

        public override int NonQueryExecuted(DbCommand command, CommandExecutedEventData e, int result)
        { Record(command, e.Duration); return result; }
        public override ValueTask<int> NonQueryExecutedAsync(DbCommand command, CommandExecutedEventData e, int result, CancellationToken cancellationToken = default)
        { Record(command, e.Duration); return new(result); }

        public override object? ScalarExecuted(DbCommand command, CommandExecutedEventData e, object? result)
        { Record(command, e.Duration); return result; }
        public override ValueTask<object?> ScalarExecutedAsync(DbCommand command, CommandExecutedEventData e, object? result, CancellationToken cancellationToken = default)
        { Record(command, e.Duration); return new(result); }

        // A cancelled command isn't a failure, so CommandCanceled isn't recorded.
        public override void CommandFailed(DbCommand command, CommandErrorEventData e) => Record(command, e.Duration, failed: true);
        public override Task CommandFailedAsync(DbCommand command, CommandErrorEventData e, CancellationToken cancellationToken = default)
        { Record(command, e.Duration, failed: true); return Task.CompletedTask; }

        private void Record(DbCommand command, TimeSpan duration, bool failed = false)
        {
            if (!failed && duration < slowerThan) return;
            try { ErrTap.Client?.RecordSpan("db.query", Name(command.CommandText), duration, failed); }
            catch { /* Reporting must never break a query. */ }
        }

        /// <summary>The verb and first table, such as "SELECT Orders". SQL can hold personal data, so it stays here.</summary>
        internal static string Name(string sql)
        {
            var verb = Verb().Match(sql);
            if (!verb.Success) return "query";
            var table = Table().Match(sql, verb.Index);
            var name = verb.Value.Trim().ToUpperInvariant();
            return table.Success ? $"{name} {table.Groups[1].Value.Trim('"', '`', '[', ']')}" : name;
        }

        // Skips the comments and SET statements that providers put first.
        [GeneratedRegex(@"^\s*(?:SELECT|INSERT|UPDATE|DELETE|MERGE|EXEC(?:UTE)?|CALL|CREATE|ALTER|DROP)\b", RegexOptions.IgnoreCase | RegexOptions.Multiline, 100)]
        private static partial Regex Verb();
        [GeneratedRegex("""\b(?:FROM|INTO|UPDATE)\s+(?:["`\[]?\w+["`\]]?\.)?(["`\[][\w ]+["`\]]|\w+)""", RegexOptions.IgnoreCase, 100)]
        private static partial Regex Table();
    }
}
