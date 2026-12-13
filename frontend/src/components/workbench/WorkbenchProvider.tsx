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

/** 仅挂在工作台与编辑器。使用真实主题色供 Ant 计算派生色，包含挂到 body 的弹层。 */
export function WorkbenchProvider({ children }: { children: ReactNode }) {
  const { locale } = useI18n();
  const { resolvedMode, accent, tone } = useTheme();
  const [config, setConfig] = useState<ThemeConfig>();
  useLayoutEffect(() => {
    const css = getComputedStyle(document.documentElement);
    const read = (key: string) => css.getPropertyValue(key).trim();
    const primary = read("--primary-color");
    setConfig({
      algorithm: [resolvedMode === "dark" ? theme.darkAlgorithm : theme.defaultAlgorithm, theme.compactAlgorithm],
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
        fontSize: 14, borderRadius: 6,
      },
      components: {
        Table: { headerBg: read("--bg-color"), headerColor: read("--text-muted-color"), rowHoverBg: read("--surface-hover-color"),
          cellPaddingBlockSM: 7, cellPaddingInlineSM: 10, cellFontSizeSM: 13 },
        Select: { optionHeight: 32, optionActiveBg: read("--surface-hover-color") },
      },
    });
  }, [resolvedMode, accent, tone]);
  return (
    <AntdRegistry>
      <ConfigProvider theme={config} locale={languages[locale as keyof typeof languages] ?? enUS}>
        {children}
      </ConfigProvider>
    </AntdRegistry>
  );
}
