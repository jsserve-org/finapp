import type { Account } from "@ledgerly/contracts";
import { openApplication } from "expo-intent-launcher";
import { useState } from "react";
import { Alert, Keyboard, Linking, Modal, Platform, ScrollView, StyleSheet, ToastAndroid, View } from "react-native";
import { Appbar, Button, Card, List, SegmentedButtons, Text, TextInput, useTheme } from "react-native-paper";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { applyEasyBalance } from "./db";
import { canCheckBalance, parseEasyBalance, type BalanceSource } from "./easyBalance";
import { useAmounts } from "./ui";

const walletPackage = "com.easycard.wallet";
const historyUrl = "https://ezweb.easycard.com.tw/search/CardSearch.php";

function openLink(url: string) {
  Linking.openURL(url).catch(() => Alert.alert("Couldn’t open the link", "Check the balance separately and enter it here."));
}

function openWallet() {
  Keyboard.dismiss();
  try {
    openApplication(walletPackage);
  } catch {
    Alert.alert("Couldn’t open Easy Wallet", "You can get the official app on Google Play or enter the balance yourself.", [
      { text: "Cancel", style: "cancel" },
      { text: "Google Play", onPress: () => openLink(`https://play.google.com/store/apps/details?id=${walletPackage}`) },
    ]);
  }
}

type Props = { accounts: Account[]; onRefresh(): void };

export function EasyBalanceAction({ accounts, onRefresh }: Props) {
  const [open, setOpen] = useState(false);
  const { hidden } = useAmounts();
  const eligible = accounts.filter(canCheckBalance);
  if (Platform.OS !== "android" || !eligible.length) return null;

  return <>
    <Button mode="outlined" icon="wallet-outline" onPress={() => {
      if (hidden) Alert.alert("Balances are hidden", "Show amounts in Accounts to review a balance.");
      else setOpen(true);
    }}>Check Easy Wallet or EasyCard</Button>
    {open && !hidden && <BalanceCheck accounts={eligible} onRefresh={onRefresh} onClose={() => setOpen(false)} />}
  </>;
}

function BalanceCheck({ accounts, onClose, onRefresh }: Props & { onClose(): void }) {
  const { colors } = useTheme();
  const { money } = useAmounts();
  // Keep the account snapshot from selection, including while another app is in front.
  const [account, setAccount] = useState<Account | undefined>(() => accounts.length === 1 ? accounts[0] : undefined);
  const [source, setSource] = useState<BalanceSource>("wallet");
  const [text, setText] = useState("");
  const [review, setReview] = useState<number | null>(null);
  const parsed = parseEasyBalance(text, source);
  const amount = account && parsed !== null && Number.isSafeInteger(parsed - account.balance.amountMinor) ? parsed : null;
  const wallet = source === "wallet";
  const back = () => {
    if (review !== null) setReview(null);
    else if (account && accounts.length > 1) { setAccount(undefined); setText(""); }
    else onClose();
  };

  function apply() {
    if (!account || review === null) return;
    let result: ReturnType<typeof applyEasyBalance>;
    try {
      result = applyEasyBalance(account, review);
    } catch {
      Alert.alert("Couldn’t save the balance", "Nothing changed. Please try again.");
      return;
    }
    onClose();
    onRefresh();
    if (result === "stale") Alert.alert("Account changed", "Nothing was applied. Check the latest balance and try again.");
    if (result === "saved") ToastAndroid.show("Balance updated", ToastAndroid.SHORT);
  }

  const title = !account ? "Choose account" : review === null ? "Check balance" : "Review balance";

  function content() {
    if (!account) return <>
      <Text variant="bodyLarge">Which TWD account tracks this wallet or card?</Text>
      <Card mode="contained">
        {accounts.map(item => <List.Item key={item.id} title={item.name}
          description={`${item.institution} · ${money(item.balance.amountMinor, "TWD")}`}
          right={props => <List.Icon {...props} icon="chevron-right" />}
          onPress={() => setAccount(item)} />)}
      </Card>
    </>;

    if (review !== null) return <>
      <View style={styles.amount}>
        <Text variant="labelLarge">New balance from {wallet ? "Easy Wallet" : "EasyCard"}</Text>
        <Text variant="displaySmall" style={{ color: colors.primary }} adjustsFontSizeToFit numberOfLines={1}>{money(review, "TWD")}</Text>
        <Text variant="bodyLarge">Change  {review > account.balance.amountMinor ? "+" : ""}{money(review - account.balance.amountMinor, "TWD")}</Text>
      </View>
      <Text variant="bodyLarge">Confirm this is the latest balance for {account.name}. This replaces its balance without adding a transaction.</Text>
      <Text style={{ color: colors.onSurfaceVariant }}>Only the account update is saved. It can sync with your other devices if sync is enabled.</Text>
      <Button mode="contained" onPress={apply}>Update balance</Button>
      <Button onPress={back}>Edit amount</Button>
    </>;

    const invalid = !!text.trim() && amount === null;
    return <>
      <SegmentedButtons<BalanceSource> value={source} onValueChange={value => {
        if (value !== source) { setSource(value); setText(""); }
      }} buttons={[{ value: "wallet", label: "Easy Wallet" }, { value: "card", label: "EasyCard" }]} />
      <Text variant="bodyLarge">{wallet
        ? "Check your 悠遊付 wallet balance in Easy Wallet. Your linked cards have separate balances."
        : "Choose your 悠遊卡 in Easy Wallet. For supported cards, use NFC in 悠遊卡加值機 to check the current balance."}</Text>
      <Button mode="contained-tonal" icon="open-in-new" onPress={openWallet}>Open Easy Wallet</Button>
      {!wallet && <View>
        <Button onPress={() => openLink(historyUrl)}>Open EasyCard history</Button>
        <Text variant="bodySmall" style={{ color: colors.onSurfaceVariant }}>Web history excludes the last three days. Check for newer purchases or top-ups.</Text>
      </View>}
      <TextInput mode="outlined" label="Balance in TWD" value={text} onChangeText={setText} multiline
        autoCapitalize="none" autoCorrect={false} autoComplete="off" importantForAutofill="no"
        placeholder={wallet ? "錢包餘額 NT$320" : "卡片餘額 NT$320"}
        error={invalid} />
      <Text variant="bodyMedium" accessibilityLiveRegion="polite"
        style={{ color: invalid ? colors.error : colors.onSurfaceVariant }}>
        {invalid ? "Enter one TWD balance. Check the label, currency and digits."
          : "Return here and type the amount or paste just the balance line. Leave out card numbers and sign-in details."}
      </Text>
      {amount === account.balance.amountMinor
        ? <Text variant="titleMedium" accessibilityLiveRegion="polite">Already matches Ledgerly. No update needed.</Text>
        : <Button mode="contained" disabled={amount === null} onPress={() => { Keyboard.dismiss(); setReview(amount); }}>Review balance</Button>}
    </>;
  }

  return <Modal visible animationType="slide" statusBarTranslucent navigationBarTranslucent onRequestClose={back}>
    <SafeAreaProvider style={{ backgroundColor: colors.background }}>
      <SafeAreaView style={{ flex: 1 }}>
        <Appbar.Header statusBarHeight={0}>
          <Appbar.BackAction onPress={back} />
          <Appbar.Content title={title} />
          <Appbar.Action icon="close" accessibilityLabel="Cancel balance check" onPress={onClose} />
        </Appbar.Header>
        <ScrollView key={title}
          keyboardShouldPersistTaps="handled" contentContainerStyle={styles.body}>
          {account && <View style={[styles.summary, { backgroundColor: colors.secondaryContainer }]}>
            <Text variant="titleMedium" style={{ color: colors.onSecondaryContainer }}>{account.name}</Text>
            <Text style={{ color: colors.onSecondaryContainer }}>In Ledgerly · {money(account.balance.amountMinor, "TWD")}</Text>
          </View>}
          {content()}
        </ScrollView>
      </SafeAreaView>
    </SafeAreaProvider>
  </Modal>;
}

const styles = StyleSheet.create({
  body: { padding: 20, gap: 16 },
  summary: { padding: 18, gap: 4, borderRadius: 20 },
  amount: { alignItems: "center", gap: 8, paddingVertical: 12 },
});
