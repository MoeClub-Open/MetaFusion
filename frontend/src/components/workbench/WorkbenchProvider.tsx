"use client";

import { useLayoutEffect, useState, type ReactNode } from "react";
import { AntdRegistry } from "@ant-design/nextjs-registry";
import { ConfigProvider, theme, type ThemeConfig } from "antd";
import zhCN from "antd/locale/zh_CN";
import zhTW from "antd/locale/zh_TW";
import enUS from "antd/locale/en_US";
import jaJP from "antd/locale/ja_JP";
import { useI18n } from "@/i18n/I18nProvider";
import { useTheme } from "@/lib/themeContext";

const languages = { "zh-CN": zhCN, "zh-TW": zhTW, "en-US": enUS, "ja-JP": jaJP };

/** Carbon 的平面分层、间距与控件尺寸由 Ant Design 实现，仅作用于工作台和编辑器。
 * 保留用户选择的主题色。挂到 body 的选择框、抽屉也通过 ConfigProvider 获得同一组值。 */
export function WorkbenchProvider({ children }: { children: ReactNode }) {
  const { locale } = useI18n();
  const { resolvedMode, accent, tone } = useTheme();
  const [config, setConfig] = useState<ThemeConfig>();
  useLayoutEffect(() => {
    const css = getComputedStyle(document.documentElement);
    const read = (key: string) => css.getPropertyValue(key).trim();
    const primary = read("--primary-color");
    const touch = window.matchMedia("(pointer: coarse)");
    const update = () => setConfig({
      algorithm: resolvedMode === "dark" ? theme.darkAlgorithm : theme.defaultAlgorithm,
      token: {
        colorPrimary: primary,
        colorInfo: primary,
        colorLink: primary,
        colorPrimaryHover: read("--primary-hover-color"),
        colorTextLightSolid: read("--primary-contrast-color"),
        colorText: read("--text-strong-color"),
        colorTextSecondary: read("--text-body-color"),
        colorTextTertiary: read("--text-muted-color"),
        colorTextPlaceholder: read("--text-faint-color"),
        colorBgLayout: read("--bg-color"),
        colorBgContainer: read("--surface-color"),
        colorBgElevated: read("--surface-color"),
        colorBorder: read("--line-strong-color"),
        colorBorderSecondary: read("--line-color"),
        colorFillAlter: read("--surface-subtle-color"),
        fontFamily: getComputedStyle(document.body).fontFamily,
        fontSize: 14, borderRadius: 0, controlHeight: touch.matches ? 40 : 32,
        lineWidthFocus: 2, colorPrimaryBorder: primary,
      },
      components: {
        Table: {
          headerBg: read("--surface-hover-color"), headerColor: read("--text-strong-color"),
          rowHoverBg: read("--surface-hover-color"), headerSplitColor: "transparent",
          cellPaddingBlockSM: 8, cellPaddingInlineSM: 12, cellFontSizeSM: 14,
        },
        Button: { primaryShadow: "none", defaultShadow: "none" },
        Select: { optionHeight: touch.matches ? 40 : 32, optionActiveBg: read("--surface-hover-color") },
      },
    });
    update();
    touch.addEventListener("change", update);
    return () => touch.removeEventListener("change", update);
  }, [resolvedMode, accent, tone]);
  return (
    <AntdRegistry>
      <ConfigProvider theme={config} locale={languages[locale as keyof typeof languages] ?? enUS}>
        {children}
      </ConfigProvider>
    </AntdRegistry>
  );
}
