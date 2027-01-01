// Settings › Sponsor: an amount opens its Stripe payment page at once, or GitHub Sponsors.
import { Image, openUrl, platform, Text, token, View } from "nsh";
import { Button as BaseButton } from "nsh/base";
import appIcon from "../../assets/icon/icon-80.png";
import { L } from "../state/i18n";
import { RELEASE_CHANNEL } from "../state/release-channel";
import { alpha, cardFill, colors, corner, duration, Icon, type IconName, SettingsGroup, SettingsRow, touch } from "../ui";

/** The author, whose handle in the text opens their profile on X. */
const HANDLE = "@huacnlee";
const AUTHOR = "https://x.com/huacnlee";

const GITHUB_SPONSORS = "https://github.com/sponsors/huacnlee";

/** Stripe Payment Links, one per amount; "other" lets the payer choose. An amount without its link is not shown. */
export const STRIPE_LINKS: Record<"5" | "20" | "50" | "other", string> = {
  "5": "https://donate.stripe.com/3cI00i5Qx9f25nR9oDffy02",
  "20": "https://donate.stripe.com/28E7sK3Ip2QEcQjcAPffy03",
  "50": "https://donate.stripe.com/aFadR892J4YM3fJgR5ffy04",
  other: "",
};

/** Desktop and the web only: Apple takes tips through in-app purchase alone, so its store builds have no such page. */
export const canSponsor = (os: string = platform.os, channel: string = RELEASE_CHANNEL) =>
  os !== "ios" && os !== "android" && !(os === "macos" && channel === "store");

const go = (url: string) => void openUrl(url).catch(() => {});

/** The fixed amounts and the size of each tile's heart. */
const TILES: [amount: "5" | "20" | "50", heart: number][] = [["5", 22], ["20", 31], ["50", 42]];

/** One amount, a large tile whose heart grows with it. */
function AmountTile(props: { amount: "5" | "20" | "50"; heart: number }) {
  return (
    <BaseButton
      testID={`sponsor-${props.amount}`}
      accessibilityLabel={`$${props.amount}`}
      onPress={() => go(STRIPE_LINKS[props.amount])}
      hoverStyle={{ backgroundColor: alpha(token("agent-7"), 0.12) }}
      activeStyle={{ backgroundColor: alpha(token("agent-7"), 0.2) }}
      style={{
        flex: 1,
        minWidth: 0,
        height: 128,
        alignItems: "center",
        justifyContent: "center",
        gap: 6,
        borderRadius: corner.group,
        borderCurve: "continuous",
        backgroundColor: cardFill(),
        cursor: "default",
        transitionProperty: "background-color",
        transitionDuration: duration.quick,
      }}
    >
      {/* One height for every heart, so the prices share a baseline. */}
      <View style={{ height: 44, alignItems: "center", justifyContent: "center" }}>
        <Icon name="heart" size={props.heart} tint={token("agent-7")} weight={1.5} washed />
      </View>
      <Text style={{ fontSize: 24, lineHeight: 30, fontWeight: "600", color: colors.text, fontVariant: ["tabular-nums"] }}>{`$${props.amount}`}</Text>
    </BaseButton>
  );
}

/** The way in, a card on the General page, right under the app's version. */
export function SponsorCard(props: { onPress: () => void }) {
  return (
    <SettingsGroup title="">
      <SettingsRow
        first
        testID="sponsor-card"
        style={{ minHeight: 64 }}
        leading={
          <View style={{ width: 40, height: 40, borderRadius: 10, borderCurve: "continuous", alignItems: "center", justifyContent: "center", backgroundColor: alpha(token("agent-7"), 0.12) }}>
            <Icon name="heart" size={22} tint={token("agent-7")} washed />
          </View>
        }
        label={L("Sponsor", "打赏作者")}
        description={L("Has Noop helped you? Tip and encourage the author.", "Noop 帮到了你？打赏并鼓励作者。")}
        onPress={props.onPress}
        control={<Icon name="chevron" size={14} tint={colors.faint} />}
      />
    </SettingsGroup>
  );
}

/** The page: the app's icon, the amounts across the page, then the other ways. */
export function SponsorPage() {
  const tiles = TILES.filter(([k]) => STRIPE_LINKS[k]);
  /** The words before and after the author's handle, which is a link. */
  const note = () => L(
    "Noop has no paid features. It is all free and open source.\nIf one day you’re happy, say your stocks went up\nor the app you wrote with Noop found a buyer,\nand you feel Noop has helped you, you can tip @huacnlee.\nAny amount is a huge encouragement.",
    "Noop 没有收费功能，都是免费且开源的。\n如果哪天你高兴，比如股票涨了，或用 Noop 写的 App 有人买单了，\n而你又认为 Noop 帮到你了，可以打赏一下 @huacnlee，\n无论多少都是莫大的鼓励。",
  ).split(HANDLE);
  const out = () => <Icon name="external-link" size={14} tint={colors.faint} />;
  const lead = (name: IconName) => <Icon name={name} size={18} tint={colors.muted} />;
  return (
    <View testID="sponsor-page" style={{ gap: 12, paddingHorizontal: touch ? 16 : 0 }}>
      <View style={{ alignItems: "center", gap: 12, paddingTop: 20, paddingBottom: 20 }}>
        <Image src={appIcon} accessibilityLabel="" style={{ width: 80, height: 80 }} />
        <Text role="header" style={{ fontSize: 22, lineHeight: 28, fontWeight: "700", color: colors.text }}>{L("Sponsor Noop", "赞助 Noop")}</Text>
        <Text testID="sponsor-note" style={{ maxWidth: 430, fontSize: touch ? 15 : 13, lineHeight: touch ? 23 : 21, textAlign: "center", color: colors.muted }}>
          {note()[0]}
          <Text role="link" testID="sponsor-author" onPress={() => go(AUTHOR)} hoverStyle={{ textDecorationLine: "underline" }} style={{ color: colors.accent, cursor: "pointer" }}>{HANDLE}</Text>
          {note()[1]}
        </Text>
      </View>
      <If when={tiles.length > 0}>
        <View style={{ flexDirection: "row", gap: 12 }}>
          <Each of={tiles}>{(t) => <AmountTile amount={t()[0]} heart={t()[1]} />}</Each>
        </View>
      </If>
      <SettingsGroup title="">
        <If when={STRIPE_LINKS.other}>
          <SettingsRow first testID="sponsor-other" style={{ minHeight: 48 }} leading={lead("pencil")} label={L("Other amount", "其他金额")} onPress={() => go(STRIPE_LINKS.other)} control={out()} />
        </If>
        <SettingsRow first={!STRIPE_LINKS.other} testID="sponsor-github" style={{ minHeight: 48 }} leading={lead("github")} label="GitHub Sponsors" onPress={() => go(GITHUB_SPONSORS)} control={out()} />
      </SettingsGroup>
    </View>
  );
}
