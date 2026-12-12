export interface HtmlInput {
  nonce: string;
  cspSource: string;
  scriptUri: string;
  styleUri: string;
}

export function webviewHtml({ nonce, cspSource, scriptUri, styleUri }: HtmlInput): string {
  const csp = [
    "default-src 'none'",
    // default-src does not cover these two: no form posts anywhere, and no <base> to repoint relative URLs.
    "form-action 'none'",
    "base-uri 'none'",
    `script-src 'nonce-${nonce}'`,
    `style-src ${cspSource} 'unsafe-inline'`,
    `font-src ${cspSource} data:`,
    `img-src ${cspSource} data:`,
  ].join("; ");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="${styleUri}">
<title>Vern</title>
</head>
<body>
<div id="root"></div>
<script nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`;
}
