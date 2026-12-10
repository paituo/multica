/**
 * The single mount point for `lib/action-sheet.ts` on non-iOS platforms.
 *
 * iOS never reaches here — `showActionSheet` forwards to the native
 * `ActionSheetIOS` and returns. This host exists so Android (and web) get an
 * equivalent bottom sheet: dimmed backdrop, one card for the options, a
 * separate card for Cancel, destructive rows in red, and the optional title
 * pinned above the list — the same information architecture iOS presents.
 *
 * Mounted once in `app/_layout.tsx`, inside SafeAreaProvider so the sheet can
 * respect the bottom inset.
 */
import { useSyncExternalStore } from "react";
import {
  Modal,
  Pressable,
  ScrollView,
  View,
  useWindowDimensions,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Text } from "@/components/ui/text";
import { cn } from "@/lib/utils";
import { continuousCorners } from "@/lib/radius";
import {
  cancelActionSheet,
  getActionSheetSnapshot,
  selectActionSheetRow,
  subscribeActionSheet,
} from "@/lib/action-sheet";

export function ActionSheetHost() {
  const request = useSyncExternalStore(
    subscribeActionSheet,
    getActionSheetSnapshot,
    getActionSheetSnapshot,
  );
  const insets = useSafeAreaInsets();
  const { height: windowHeight } = useWindowDimensions();

  if (!request) return null;

  const { options, cancelButtonIndex, destructiveButtonIndex, title } = request;
  // iOS keeps Cancel visually detached from the action list; mirror that.
  const hasCancel =
    typeof cancelButtonIndex === "number" &&
    cancelButtonIndex >= 0 &&
    cancelButtonIndex < options.length;

  return (
    <Modal
      visible
      transparent
      animationType="fade"
      onRequestClose={() => cancelActionSheet(request)}
      statusBarTranslucent
    >
      <Pressable
        className="flex-1 justify-end bg-black/40"
        onPress={() => cancelActionSheet(request)}
      >
        <View
          className="px-3 gap-2"
          style={{ paddingBottom: Math.max(insets.bottom, 12) }}
        >
          <View
            className="bg-popover overflow-hidden"
            style={[continuousCorners, { borderRadius: 14 }]}
          >
            {title ? (
              <View className="px-4 py-3 border-b border-border">
                <Text className="text-center text-xs text-muted-foreground">
                  {title}
                </Text>
              </View>
            ) : null}

            <ScrollView
              bounces={false}
              style={{ maxHeight: windowHeight * 0.7 }}
            >
              {options.map((label, index) => {
                if (hasCancel && index === cancelButtonIndex) return null;
                const destructive = index === destructiveButtonIndex;
                return (
                  <Pressable
                    key={`${request.id}-${index}`}
                    onPress={() => selectActionSheetRow(request, index)}
                    className="px-4 py-3.5 active:bg-secondary border-b border-border last:border-b-0"
                    accessibilityRole="button"
                  >
                    <Text
                      className={cn(
                        "text-center text-base",
                        destructive
                          ? "text-destructive font-medium"
                          : "text-foreground",
                      )}
                      numberOfLines={1}
                    >
                      {label}
                    </Text>
                  </Pressable>
                );
              })}
            </ScrollView>
          </View>

          {hasCancel ? (
            <View
              className="bg-popover overflow-hidden"
              style={[continuousCorners, { borderRadius: 14 }]}
            >
              <Pressable
                onPress={() => cancelActionSheet(request)}
                className="px-4 py-3.5 active:bg-secondary"
                accessibilityRole="button"
              >
                <Text className="text-center text-base font-semibold text-foreground">
                  {options[cancelButtonIndex]}
                </Text>
              </Pressable>
            </View>
          ) : null}
        </View>
      </Pressable>
    </Modal>
  );
}
