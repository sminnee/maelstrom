// The viewer-request CloudFront Function of maelstrom.sminn.ee (runtime cloudfront-js-2.0).
// It maps a page URL to the page's index.html, so /changelog/ and /changelog both serve
// /changelog/index.html. A URI whose last segment has a "." is a file and passes unchanged.
// site/scripts/deploy.sh publishes this file on each deploy. Keep it under 10 KB, and use
// only var, functions and plain string methods.
function handler(event) {
  var request = event.request;
  var uri = request.uri;
  if (uri.charAt(uri.length - 1) === '/') {
    request.uri = uri + 'index.html';
  } else if (uri.slice(uri.lastIndexOf('/') + 1).indexOf('.') === -1) {
    request.uri = uri + '/index.html';
  }
  return request;
}
