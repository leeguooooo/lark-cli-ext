// Re-evaluate PATH on every invocation. Delegate ambiguous layouts to Bun.
export function wrapper(binary: string, marker: string): string {
  const quoted = "'" + binary.replaceAll("'", "'\\''") + "'";
  return `#!/bin/sh
${marker}
intercept=no
case "$1" in
  im) case "$2" in +messages-send|+chat-search) intercept=yes ;; esac ;;
esac
case "$1" in
  auth|config|profile|install) ;;
  *)
    if [ "$intercept" != yes ] && [ -x /bin/realpath ]; then
      rest=$PATH:
      while [ -n "$rest" ]; do
        dir=\${rest%%:*}
        rest=\${rest#*:}
        [ -n "$dir" ] || continue
        candidate=$dir/lark-cli
        [ -f "$candidate" ] && [ -x "$candidate" ] || continue
        [ "$candidate" -ef "$0" ] && continue
        script=$(/bin/realpath "$candidate" 2>/dev/null) || break
        case "$script" in
          */@larksuite/cli/scripts/run.js)
            bin=\${script%/scripts/run.js}/bin/lark-cli
            if [ -f "$bin" ] && [ -x "$bin" ]; then exec "$bin" "$@"; fi ;;
        esac
        break
      done
    fi ;;
esac
exec ${quoted} __shim "$@"
`;
}
