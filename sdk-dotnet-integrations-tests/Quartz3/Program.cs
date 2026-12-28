await using var collector = await Collector.Start();
await QuartzTests.Run(collector);
Console.WriteLine("ErrTap.Quartz3 tests passed");
