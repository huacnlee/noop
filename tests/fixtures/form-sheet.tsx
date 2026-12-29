/** The entry `form-sheet.test.tsx` opens: a `FormSheet` taller than what the keyboard leaves, its first field focused. */
import { mount, View } from "nsh";
import { Input } from "nsh/base";
import { FormSheet } from "../../src/ui";

mount(() => (
  <FormSheet full testID="form" open title="Add" closeLabel="Close" action={{ label: "Add", onPress() {} }} onClose={() => {}}>
    <Input testID="first" autoFocus style={{ height: 44 }} />
    <View style={{ height: 500 }} />
    <Input testID="last" style={{ height: 44 }} />
  </FormSheet>
));
