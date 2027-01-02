/** What the phone box last saved, so leaving it saves every real change. */
export function createSavedPhone(initial: string) {
  let saved: string | null = initial;

  return {
    keep: (phone: string): void => {
      saved = phone;
    },
    forget: (): void => {
      saved = null;
    },
    needsSave: (phone: string): boolean => phone !== saved,
  };
}
