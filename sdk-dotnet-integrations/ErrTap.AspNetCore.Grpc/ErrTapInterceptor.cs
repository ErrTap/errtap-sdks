using ErrTap;
using Grpc.AspNetCore.Server;
using Grpc.Core;
using Grpc.Core.Interceptors;

namespace Microsoft.Extensions.DependencyInjection
{
    public static class ErrTapGrpcExtensions
    {
        /// <summary>Report errors from every gRPC service in this app.</summary>
        public static void AddErrTap(this GrpcServiceOptions options) => options.Interceptors.Add<ErrTapInterceptor>();
    }
}

namespace ErrTap
{
    /// <summary>
    /// gRPC turns an exception into a status before <c>UseErrTap</c> can see it, so it is reported here.
    /// </summary>
    public sealed class ErrTapInterceptor : Interceptor
    {
        public override async Task<TResponse> UnaryServerHandler<TRequest, TResponse>(TRequest request, ServerCallContext context, UnaryServerMethod<TRequest, TResponse> continuation)
        {
            try { return await continuation(request, context).ConfigureAwait(false); }
            catch (Exception ex) when (Report(ex, context)) { throw; }
        }

        public override async Task<TResponse> ClientStreamingServerHandler<TRequest, TResponse>(IAsyncStreamReader<TRequest> requestStream, ServerCallContext context, ClientStreamingServerMethod<TRequest, TResponse> continuation)
        {
            try { return await continuation(requestStream, context).ConfigureAwait(false); }
            catch (Exception ex) when (Report(ex, context)) { throw; }
        }

        public override async Task ServerStreamingServerHandler<TRequest, TResponse>(TRequest request, IServerStreamWriter<TResponse> responseStream, ServerCallContext context, ServerStreamingServerMethod<TRequest, TResponse> continuation)
        {
            try { await continuation(request, responseStream, context).ConfigureAwait(false); }
            catch (Exception ex) when (Report(ex, context)) { throw; }
        }

        public override async Task DuplexStreamingServerHandler<TRequest, TResponse>(IAsyncStreamReader<TRequest> requestStream, IServerStreamWriter<TResponse> responseStream, ServerCallContext context, DuplexStreamingServerMethod<TRequest, TResponse> continuation)
        {
            try { await continuation(requestStream, responseStream, context).ConfigureAwait(false); }
            catch (Exception ex) when (Report(ex, context)) { throw; }
        }

        // Always false: the exception carries on with its original stack.
        private static bool Report(Exception exception, ServerCallContext context)
        {
            try
            {
                // The caller hung up or ran out of time.
                if (context.CancellationToken.IsCancellationRequested && exception is OperationCanceledException or IOException) return false;
                // Other statuses, such as NotFound, are answers rather than failures.
                var status = exception is RpcException rpc ? rpc.StatusCode : StatusCode.Unknown;
                if (status is not (StatusCode.Unknown or StatusCode.Internal or StatusCode.DataLoss)) return false;
                ErrTap.CaptureException(exception, new Dictionary<string, object?>
                {
                    ["tags"] = new Dictionary<string, object?>
                    {
                        ["grpc.method"] = context.Method, ["grpc.status"] = status.ToString(), ["handled"] = "no", ["mechanism"] = "grpc",
                    },
                });
            }
            catch { /* Reporting must never replace the application's exception. */ }
            return false;
        }
    }
}
