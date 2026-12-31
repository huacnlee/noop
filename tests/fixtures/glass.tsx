/** The entry `glass.test.tsx` opens: the styles of the surfaces that float over a conversation, of the Merge button and of a menu, for each material. */
import { mount, Text, View } from "nsh";
import { clearComposerGlass, clearGlassPill, liquidGlassButton, sendGlass, type FloatingMaterial } from "../../src/ui/glass";
import { menuPopup } from "../../src/ui/menu";

const styles = (m: FloatingMaterial) => ({
  "composer": clearComposerGlass(24, false, m),
  "composer, typing": clearComposerGlass(24, true, m),
  "back to bottom": clearGlassPill({ tone: "neutral" }, m),
  "new messages": clearGlassPill({ tone: "accent" }, m),
  "notice": clearGlassPill({ interactive: false }, m),
  "merge": liquidGlassButton("success", false, m),
  "merging": liquidGlassButton("success", true, m),
});

mount(() => (
  <View>
    <Text testID="liquid">{JSON.stringify({ ...styles("liquid"), "send": sendGlass(false, "liquid"), "send, empty": sendGlass(true, "liquid") })}</Text>
    <Text testID="blur">{JSON.stringify(styles("blur"))}</Text>
    <Text testID="menu">{JSON.stringify({ liquid: menuPopup(true), fallback: menuPopup(false) })}</Text>
  </View>
));
