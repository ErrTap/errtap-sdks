await using var collector = await Collector.Start();
var tests = new (string Name, Func<Collector, Task> Run)[]
{
    ("Serilog", LoggingTests.Serilog),
    ("Serilog request logging", LoggingTests.SerilogRequestLogging),
    ("NLog", LoggingTests.NLog),
    ("log4net", LoggingTests.Log4Net),
    ("EntityFrameworkCore", AppTests.EntityFramework),
    ("OpenTelemetry", AppTests.OpenTelemetry),
    ("Grpc", AppTests.GrpcServices),
    ("Hangfire", AppTests.HangfireJobs),
    ("Quartz", QuartzTests.Run),
};
var failed = 0;
foreach (var (name, run) in tests)
{
    try { await run(collector); Console.WriteLine("ok    " + name); }
    catch (Exception ex) { failed++; Console.WriteLine($"FAIL  {name}: {ex}"); }
}
return failed == 0 ? 0 : 1;
