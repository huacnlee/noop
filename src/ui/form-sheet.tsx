import type { JSX } from "nsh";
import { effect, keyboardFrame, platform, safeAreaInsets, Scroll, signal, Text, View } from "nsh";
import { Button as BaseButton, createNavStack, Dialog, NavPage, NavStack } from "nsh/base";
import { Icon } from "./icons";
import { Spinner } from "./index";
import { colors } from "./theme";

/** iPhone and iPad: a form or a confirmation is a `FormSheet` there, and the app's own centered card elsewhere. */
export const usesFormSheet = platform.os === "ios";

/** What a form does, at the end of its sheet's bar. */
export type FormSheetAction = {
  /** One short word ("Merge"): the sheet's title says the rest. */
  label: string;
  /** `success` for a merge or an approval, `danger` for what goes past a check. */
  tone?: "accent" | "success" | "danger";
  disabled?: boolean;
  loading?: boolean;
  onPress: () => void;
  testID?: string;
};

/**
 * iOS: a form or a confirmation as the system's own sheet. The bar holds close, the title and the action, so the action
 * stays in reach with the keyboard up; the fields scroll under it. The sheet rests at half height, is dragged to full
 * height or down to close, and goes to full height by itself once the keyboard is up.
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
  onClose: () => void;
  children: JSX.Element;
}) {
  const pages = createNavStack<"form">(["form"]);
  const detent = signal<"medium" | "large">("medium");
  // The keyboard of the page behind may still be on its way down as the sheet opens: only one raised from the sheet counts.
  let clear = false;
  effect(() => {
    if (!props.open) {
      clear = false;
      detent.set("medium");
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
            // UIKit's own close button, which presses the view in `headerLeft`
            ios={{ headerLeftSystemItem: "close" }}
            headerLeft={
              <BaseButton testID={props.closeTestID} accessibilityLabel={props.closeLabel} onPress={props.onClose} class="active:opacity-60"
                style={{ width: 44, height: 44, alignItems: "center", justifyContent: "center" }}>
                <Icon name="close" size={18} tint={colors.text} />
              </BaseButton>
            }
            headerRight={<SheetAction action={props.action} />}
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

function SheetAction(props: { action: FormSheetAction }) {
  const idle = () => !!props.action.disabled || !!props.action.loading;
  const tint = () => idle() ? colors.faint
    : props.action.tone === "danger" ? colors.danger
      : props.action.tone === "success" ? colors.prApproved : colors.info;
  return (
    <BaseButton testID={props.action.testID} accessibilityLabel={props.action.label} disabled={idle()} onPress={() => props.action.onPress()} class="active:opacity-60"
      style={{ minWidth: 44, height: 44, paddingHorizontal: 8, flexDirection: "row", alignItems: "center", justifyContent: "center" }}>
      <If when={props.action.loading} else={<Text style={{ fontSize: 17, fontWeight: "600", color: tint(), numberOfLines: 1 }}>{props.action.label}</Text>}>
        <Spinner size={18} tint={colors.muted} />
      </If>
    </BaseButton>
  );
}

/** A component of the page, so its insets are the sheet's. */
function SheetBody(props: { testID?: string; children: JSX.Element }) {
  const insets = safeAreaInsets();
  return (
    <Scroll keyboardDismissMode="interactive" keyboardShouldPersistTaps="handled" style={{ flex: 1 }}>
      <View testID={props.testID} style={{ gap: 20, paddingHorizontal: 16, paddingTop: 8, paddingBottom: insets().bottom + 20 }}>
        {props.children}
      </View>
    </Scroll>
  );
}
