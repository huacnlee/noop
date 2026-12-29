import type { JSX } from "nsh";
import { effect, keyboardFrame, platform, safeAreaInsets, Scroll, signal, Text, untracked, View, windowSize } from "nsh";
import { Button as BaseButton, createNavStack, Dialog, NavPage, NavStack } from "nsh/base";
import { colors } from "./theme";

/** iPhone and iPad: a form or a confirmation is a `FormSheet` there, and the app's own centered card elsewhere. */
export const usesFormSheet = platform.os === "ios";

/** What a form does, at the end of its sheet's bar. */
export type FormSheetAction = {
  /** One short word ("Merge"): the sheet's title says the rest. */
  label: string;
  disabled?: boolean;
  /** Under way: not pressable again. */
  loading?: boolean;
  onPress: () => void;
  testID?: string;
};

/**
 * iOS: a form or a confirmation as the system's own sheet. The bar holds close, the title and the action, so the action
 * stays in reach with the keyboard up; the fields scroll under it. The sheet rests at half height (`full`: at full
 * height), is dragged to full height or down to close, and goes to full height by itself once the keyboard is up.
 */
export function FormSheet(props: {
  testID?: string;
  open: boolean;
  title: string;
  action: FormSheetAction;
  /** The close button's accessible name, in the app's language. */
  closeLabel: string;
  closeTestID?: string;
  /** Why the action did not go through. It stays under the bar, where neither the keyboard nor scrolling hides it. */
  note?: string;
  noteTestID?: string;
  /** Opens at full height: an editor, whose first field often takes the focus, so the keyboard comes up with the sheet. */
  full?: boolean;
  onClose: () => void;
  children: JSX.Element;
}) {
  const pages = createNavStack<"form">(["form"]);
  const rest = () => (props.full ? "large" as const : "medium" as const);
  const detent = signal<"medium" | "large">(untracked(rest));
  // The keyboard of the page behind may still be on its way down as the sheet opens: only one raised from the sheet counts.
  let clear = false;
  effect(() => {
    if (!props.open) {
      clear = false;
      detent.set(rest());
      return;
    }
    if (keyboardFrame().height <= 0) clear = true;
    else if (clear) detent.set("large");
  });
  return (
    <Dialog
      open={props.open}
      presentation="formSheet"
      detents={["medium", "large"]}
      detent={detent()}
      onDetentChange={(e) => detent.set(e.detent === "large" ? "large" : "medium")}
      grabber
      accessibilityLabel={props.title}
      onOpenChange={({ open }) => !open && props.onClose()}
      style={{ flex: 1, backgroundColor: colors.popover }}
    >
      <NavStack state={pages} style={{ flex: 1 }}>
        {() => (
          <NavPage
            title={props.title}
            headerShadowVisible={false}
            headerStyle={{ backgroundColor: colors.popover, color: colors.text, tintColor: colors.text }}
            // UIKit's own buttons: centered in their glass, the whole of it pressable, dimmed while disabled
            ios={{
              headerLeftItems: [{ key: props.closeTestID ?? "form-sheet-close", systemItem: "close", label: props.closeLabel, onPress: () => props.onClose() }],
              headerRightItems: [{
                key: props.action.testID ?? "form-sheet-action", label: props.action.label,
                disabled: !!props.action.disabled || !!props.action.loading, onPress: () => props.action.onPress(),
              }],
            }}
            // what the buttons above stand in for: shown where NSH draws the bar itself (its headless tests)
            headerLeft={<BarButton testID={props.closeTestID} label={props.closeLabel} onPress={() => props.onClose()} />}
            headerRight={<BarButton testID={props.action.testID} label={props.action.label} disabled={!!props.action.disabled || !!props.action.loading} onPress={() => props.action.onPress()} />}
            style={{ backgroundColor: colors.popover }}
          >
            <If when={props.note}>
              <Text testID={props.noteTestID} style={{ paddingHorizontal: 16, paddingTop: 4, paddingBottom: 8, fontSize: 14, lineHeight: 20, color: colors.danger }}>{props.note}</Text>
            </If>
            <SheetBody testID={props.testID}>{props.children}</SheetBody>
          </NavPage>
        )}
      </NavStack>
    </Dialog>
  );
}

function BarButton(props: { testID?: string; label: string; disabled?: boolean; onPress: () => void }) {
  return (
    <BaseButton testID={props.testID} disabled={props.disabled} onPress={props.onPress} class="active:opacity-60" style={{ minHeight: 44, justifyContent: "center" }}>
      <Text style={{ fontSize: 17, color: props.disabled ? colors.faint : colors.text }}>{props.label}</Text>
    </BaseButton>
  );
}

/** A component of the page, so its insets are the sheet's. */
function SheetBody(props: { testID?: string; children: JSX.Element }) {
  const insets = safeAreaInsets();
  // The fields end above the keyboard, so the last one scrolls into sight. NSH makes this room itself, but not for a field
  // focused as the sheet opens: the keyboard is up before the sheet is laid out. In a wide window (iPad, and an
  // iPhone on its side) it is left to NSH: an iPad's sheet does not stand on the window's bottom edge.
  const keyboard = () => (windowSize().width < 600 ? keyboardFrame().height : 0);
  return (
    <Scroll testID={props.testID && `${props.testID}-scroll`} keyboardDismissMode="interactive" keyboardShouldPersistTaps="handled" style={{ flex: 1, marginBottom: keyboard() }}>
      <View testID={props.testID} style={{ gap: 20, paddingHorizontal: 16, paddingTop: 8, paddingBottom: (keyboard() > 0 ? 0 : insets().bottom) + 20 }}>
        {props.children}
      </View>
    </Scroll>
  );
}
