import { SymbolView, type SFSymbol, type SymbolWeight } from "expo-symbols";
import { View, type StyleProp, type ViewStyle } from "react-native";

import { useTheme, type ColorToken } from "../theme.ts";

export type IconName = SFSymbol;

export type IconProps = {
  /** An SF Symbol's name, as `Image(systemName:)` takes it. */
  name: IconName;
  /** Its point size, as SwiftUI's `.font(.system(size:))`: the symbol is drawn that size, its frame `size` square. */
  size?: number;
  weight?: SymbolWeight;
  color?: ColorToken;
  /** A color that isn't a token: a data color, or one passed down. */
  tint?: string;
  style?: StyleProp<ViewStyle>;
};

/**
 * The symbol is drawn at `size` points and centered, as SwiftUI draws it, never scaled to a box:
 * symbols differ in shape (a minus is short, an envelope wide), and fitting each to one box made
 * most of them too big. It can spill past the square frame the layout sees, as SwiftUI's does.
 */
const BOX = 2;

/** An SF Symbol, drawn by the system: decorative, so the control around it carries the label. */
export function Icon({
  name,
  size = 17,
  weight = "regular",
  color = "foreground",
  tint,
  style,
}: IconProps) {
  const theme = useTheme();
  return (
    <View
      style={[{ width: size, height: size, alignItems: "center", justifyContent: "center" }, style]}
      accessible={false}
      accessibilityElementsHidden
    >
      <SymbolView
        name={name}
        weight={weight}
        tintColor={tint ?? theme.colors[color]}
        pointSize={size}
        resizeMode="center"
        style={{ position: "absolute", width: size * BOX, height: size * BOX }}
      />
    </View>
  );
}
