"""Compress each large JSON response, for every route at once.

See docs/dev/orchestrator-server.md, "Compression".
"""

from aiohttp import hdrs, web
from aiohttp.typedefs import Handler

#: Below this body size, the coding's overhead eats the gain.
COMPRESS_MIN_BYTES = 1024


@web.middleware
async def compress_json(request: web.Request, handler: Handler) -> web.StreamResponse:
    """Turn on aiohttp's compression for a JSON body of ``COMPRESS_MIN_BYTES`` or more."""
    response = await handler(request)
    if (
        isinstance(response, web.Response)
        and not response.prepared
        and response.content_type == "application/json"
        and isinstance(response.body, bytes)
        and len(response.body) >= COMPRESS_MIN_BYTES
        and hdrs.CONTENT_ENCODING not in response.headers
    ):
        response.headers[hdrs.VARY] = hdrs.ACCEPT_ENCODING
        response.enable_compression()
    return response
