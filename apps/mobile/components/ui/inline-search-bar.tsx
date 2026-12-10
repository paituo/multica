/**
 * In-page search field for Android (and web), where the native header search bar
 * is unavailable.
 *
 * Why this exists: `useNativeSearchBar` wires iOS's `UISearchController` through
 * `headerSearchBarOptions`. That option is consumed only by react-native-screens'
 * iOS stack — the Android side implements `SearchBarView` as a standalone header
 * *subview* (see `ScreenStackHeaderConfig.kt`, `Type.SEARCH_BAR`) and never reads
 * `headerSearchBarOptions`. Passing it on Android is therefore a silent no-op:
 * the picker renders its full list with no way to filter, and the query stays "".
 *
 * The alternative — mounting a `ScreenStackHeaderSubview type="searchBar"` inside
 * every picker's `Stack.Screen` — ties seven routes to a third-party header
 * implementation detail and behaves differently across rn-screens versions. A
 * plain field above the list is boring, predictable, and platform-independent.
 *
 * iOS keeps the native bar: this component is only rendered when the hook decides
 * the platform has no native equivalent.
 */
import { Ionicons } from "@expo/vector-icons";
import { Pressable, TextInput, View } from "react-native";
import { MOBILE_PLACEHOLDER_COLOR } from "@/components/ui/input-tokens";
import { THEME } from "@/lib/theme";
import { useColorScheme } from "@/lib/use-color-scheme";
import { useT } from "@/lib/i18n";

type Props = {
  value: string;
  onChangeText: (next: string) => void;
  placeholder: string;
  autoFocus?: boolean;
};

export function InlineSearchBar({ value, onChangeText, placeholder, autoFocus }: Props) {
  const { colorScheme } = useColorScheme();
  const tokens = THEME[colorScheme];
  const { t } = useT("common");

  return (
    <View className="px-4 pb-2 pt-3">
      <View className="h-10 flex-row items-center gap-2 rounded-lg bg-muted px-3">
        <Ionicons name="search" size={16} color={tokens.mutedForeground} />
        {/*
          Matches the iOS bar's contract: typing filters immediately and the clear
          button resets to the full list. `clearButtonMode` is iOS-only, hence the
          explicit Pressable below instead of a native accessory.
        */}
        <TextInput
          value={value}
          onChangeText={onChangeText}
          placeholder={placeholder}
          placeholderTextColor={MOBILE_PLACEHOLDER_COLOR}
          className="flex-1 text-base text-foreground"
          autoFocus={autoFocus}
          autoCapitalize="none"
          autoCorrect={false}
          returnKeyType="search"
          accessibilityLabel={placeholder}
        />
        {value.length > 0 && (
          <Pressable
            onPress={() => onChangeText("")}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel={t("actions.clear_search")}
          >
            <Ionicons name="close-circle" size={16} color={tokens.mutedForeground} />
          </Pressable>
        )}
      </View>
    </View>
  );
}
