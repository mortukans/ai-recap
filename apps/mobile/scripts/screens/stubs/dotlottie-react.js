// Web-only stub (screenshot mode): lottie-react-native's web build needs @lottiefiles/dotlottie-react,
// which this app doesn't ship. Rendering nothing matches the app's own "no Lottie player" fallback
// (design/Lottie.tsx). Resolved only for platform 'web' — see metro.config.js.
function DotLottieReact() {
  return null;
}
module.exports = { DotLottieReact };
