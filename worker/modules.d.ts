// HTML files imported by the Worker are bundled as text (Wrangler's default rule).
declare module '*.html' {
  const text: string;
  export default text;
}

// Audio files imported by worker/inline.ts are bundled as binary Data modules.
declare module '*.ogg' {
  const data: ArrayBuffer;
  export default data;
}
declare module '*.m4a' {
  const data: ArrayBuffer;
  export default data;
}
