// HTML files imported by the Worker are bundled as text (Wrangler's default rule).
declare module '*.html' {
  const text: string;
  export default text;
}
