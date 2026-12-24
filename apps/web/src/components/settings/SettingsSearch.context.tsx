import { createContext, type ReactNode, useContext, useMemo } from "react";

import { CompactDropdownContext } from "../ui/compactDropdown";

type SettingsSearchContextValue = {
  query: string;
  terms: ReadonlyArray<string>;
};

const SettingsSearchContext = createContext<SettingsSearchContextValue>({
  query: "",
  terms: [],
});

export function SettingsSearchProvider({
  query,
  terms,
  children,
}: SettingsSearchContextValue & { children: ReactNode }) {
  const value = useMemo(() => ({ query, terms }), [query, terms]);

  return (
    <CompactDropdownContext.Provider value>
      <SettingsSearchContext.Provider value={value}>{children}</SettingsSearchContext.Provider>
    </CompactDropdownContext.Provider>
  );
}

export function useSettingsSearch() {
  return useContext(SettingsSearchContext);
}
