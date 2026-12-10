/**
 * Cross-platform search field for the picker routes. Returns the live query and,
 * on platforms without a native header search bar, a component to render above
 * the list.
 *
 * iOS: wires a native `UISearchController` through react-native-screens'
 * `headerSearchBarOptions` — the header owns the field, so `searchBar` is null and
 * the page body needs no extra element.
 *
 * Android / web: react-native-screens does not consume `headerSearchBarOptions`
 * (its `SearchBarView` is a standalone header *subview*, mounted through
 * `ScreenStackHeaderSubview type="searchBar"` — a different API entirely). Passing
 * the iOS option there is a silent no-op: no field appears and the query stays "",
 * leaving the picker unfilterable. So those platforms get `InlineSearchBar`
 * instead, rendered by the caller.
 *
 * Used by every search-enabled picker route on mobile (issue/project/label/lead/
 * mention). Pair with `useScrollToTopOnChange` in the body to reset the list scroll
 * position when the filter changes.
 *
 * Why this exists rather than inlining `setOptions` in every route:
 *   - Cancel button contract: `cancelSearch()` clears the native text but does NOT
 *     fire `onChangeText`, so the route MUST reset query state in
 *     `onCancelButtonPress`. Easy to forget when copy-pasted.
 *   - Sensible defaults (autoCapitalize: "none", hideWhenScrolling: false) match the
 *     standard iOS picker pattern; one place to revise.
 *   - The Android fallback is decided once instead of seven times.
 *
 * Requires the Stack.Screen to register `headerShown: true` + a `title` in the
 * layout (iOS only). See `apps/mobile/app/(app)/[workspace]/_layout.tsx`.
 */
import { useLayoutEffect, useState, type ReactElement } from "react";
import { Platform } from "react-native";
import { useNavigation } from "expo-router";
import type { NativeSyntheticEvent, TextInputFocusEventData } from "react-native";
import { InlineSearchBar } from "@/components/ui/inline-search-bar";

export type SearchBarBinding = {
  /** Current filter text. Empty string means "no filter". */
  query: string;
  /** Element to render above the list, or null when the header owns the field. */
  searchBar: ReactElement | null;
};

export function useNativeSearchBar(
  placeholder: string,
  options?: { autoFocus?: boolean },
): SearchBarBinding {
  const navigation = useNavigation();
  const [query, setQuery] = useState("");
  const autoFocus = options?.autoFocus;
  // Captured once per render: Platform.OS cannot change without a reload, and
  // using it in the effect deps would be a needless identity churn.
  const hasNativeBar = Platform.OS === "ios";

  useLayoutEffect(() => {
    if (!hasNativeBar) return;
    navigation.setOptions({
      headerSearchBarOptions: {
        placeholder,
        autoCapitalize: "none",
        hideWhenScrolling: false,
        // Opt-in: pickers whose primary action is typing (assignee, label,
        // project, lead) set this so the keyboard appears on mount. Apple HIG
        // cautions against auto-keyboard for browse-first lists; pass
        // `autoFocus: true` only when the picker is search-first.
        autoFocus,
        onChangeText: (e: NativeSyntheticEvent<TextInputFocusEventData>) =>
          setQuery(e.nativeEvent.text),
        onCancelButtonPress: () => setQuery(""),
      },
    });
  }, [navigation, placeholder, autoFocus, hasNativeBar]);

  if (hasNativeBar) {
    return { query, searchBar: null };
  }

  return {
    query,
    searchBar: (
      <InlineSearchBar
        value={query}
        onChangeText={setQuery}
        placeholder={placeholder}
        autoFocus={autoFocus}
      />
    ),
  };
}
