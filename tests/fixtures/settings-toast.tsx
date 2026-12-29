import { mount, View } from "nsh";
import { createSettingsToast, SettingsToast } from "../../src/settings/settings-toast";
import { Button } from "../../src/ui";

function App() {
  const toast = createSettingsToast();
  return (
    <View style={{ flex: 1, padding: 24, gap: 8 }}>
      <Button testID="ok" label="Merge" onPress={() => toast.show("Merged noop#1")} />
      <Button testID="fail" label="Fail" onPress={() => toast.show("PR has merge conflicts.", "danger")} />
      <SettingsToast state={toast} />
    </View>
  );
}
mount(App);
