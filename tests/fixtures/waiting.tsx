import { mount, View } from "nsh";
import { colors, Waiting } from "../../src/ui";

const since = new Date().toISOString();
mount(() => <View style={{ flex: 1, padding: 24, backgroundColor: colors.background }}><Waiting since={since} /></View>);
