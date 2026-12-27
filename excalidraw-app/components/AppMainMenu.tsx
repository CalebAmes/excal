import React from "react";
import {
  loginIcon,
  ExcalLogo,
  eyeIcon,
  PlusIcon,
  share,
  usersIcon,
} from "@excalidraw/excalidraw/components/icons";
import { ExcalidrawLogo } from "@excalidraw/excalidraw/components/ExcalidrawLogo";
import type { Theme } from "@excalidraw/excalidraw/element/types";
import { MainMenu } from "@excalidraw/excalidraw/index";
import { isExcalidrawPlusSignedUser } from "../app_constants";
import { PLUS_LINKS_ENABLED } from "../selfhost/config";
import { boardsIcon } from "../selfhost/icons";
import { LanguageList } from "../app-language/LanguageList";
import { saveDebugState } from "./DebugCanvas";

export const AppMainMenu: React.FC<{
  onCollabDialogOpen: () => any;
  isCollaborating: boolean;
  isCollabEnabled: boolean;
  /** editing a server board (self-host) */
  isBoard?: boolean;
  onNewBoard?: () => void;
  onOpenBoards?: () => void;
  onShare?: () => void;
  /** the name other people see next to your cursor (server boards) */
  onChangeName?: () => void;
  theme: Theme | "system";
  setTheme: (theme: Theme | "system") => void;
  refresh: () => void;
}> = React.memo((props) => {
  return (
    <MainMenu>
      <MainMenu.ItemCustom className="AppMainMenu__brand">
        <ExcalidrawLogo size="xs" withText />
      </MainMenu.ItemCustom>
      <MainMenu.Separator />
      {props.isBoard && (
        <>
          <MainMenu.Item
            icon={boardsIcon}
            onSelect={() => props.onOpenBoards?.()}
          >
            Boards…
          </MainMenu.Item>
          <MainMenu.Item icon={share} onSelect={() => props.onShare?.()}>
            Share…
          </MainMenu.Item>
          <MainMenu.Item icon={PlusIcon} onSelect={() => props.onNewBoard?.()}>
            New board
          </MainMenu.Item>
          <MainMenu.Separator />
        </>
      )}
      <MainMenu.DefaultItems.LoadScene />
      <MainMenu.DefaultItems.SaveToActiveFile />
      <MainMenu.DefaultItems.Export />
      <MainMenu.DefaultItems.SaveAsImage />
      {props.onChangeName && (
        <MainMenu.Item icon={usersIcon} onSelect={() => props.onChangeName?.()}>
          Your name…
        </MainMenu.Item>
      )}
      {props.isCollabEnabled && (
        <MainMenu.DefaultItems.LiveCollaborationTrigger
          isCollaborating={props.isCollaborating}
          onSelect={() => props.onCollabDialogOpen()}
        />
      )}
      <MainMenu.DefaultItems.CommandPalette className="highlighted" />
      <MainMenu.DefaultItems.SearchMenu />
      <MainMenu.DefaultItems.Help />
      <MainMenu.DefaultItems.ClearCanvas />
      <MainMenu.Separator />
      {PLUS_LINKS_ENABLED && (
        <MainMenu.ItemLink
          icon={ExcalLogo}
          href={`${
            import.meta.env.VITE_APP_PLUS_LP
          }/plus?utm_source=excalidraw&utm_medium=app&utm_content=hamburger`}
          className=""
        >
          Excalidraw+
        </MainMenu.ItemLink>
      )}
      <MainMenu.DefaultItems.Socials />
      {PLUS_LINKS_ENABLED && (
        <MainMenu.ItemLink
          icon={loginIcon}
          href={`${import.meta.env.VITE_APP_PLUS_APP}${
            isExcalidrawPlusSignedUser ? "" : "/sign-up"
          }?utm_source=signin&utm_medium=app&utm_content=hamburger`}
          className="highlighted"
        >
          {isExcalidrawPlusSignedUser ? "Sign in" : "Sign up"}
        </MainMenu.ItemLink>
      )}
      {import.meta.env.DEV && (
        <MainMenu.Item
          icon={eyeIcon}
          onClick={() => {
            if (window.visualDebug) {
              delete window.visualDebug;
              saveDebugState({ enabled: false });
            } else {
              window.visualDebug = { data: [] };
              saveDebugState({ enabled: true });
            }
            props?.refresh();
          }}
        >
          Visual Debug
        </MainMenu.Item>
      )}
      <MainMenu.Separator />
      <MainMenu.DefaultItems.ToggleTheme
        allowSystemTheme
        theme={props.theme}
        onSelect={props.setTheme}
      />
      <MainMenu.ItemCustom>
        <LanguageList style={{ width: "100%" }} />
      </MainMenu.ItemCustom>
      <MainMenu.DefaultItems.ChangeCanvasBackground />
    </MainMenu>
  );
});
