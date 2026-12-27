/** Names of acts in an imported script (PDF, text, Word – #623; Final Draft – #697): capitals, alone on their line. */
const ACT_NUMBER = '(?:\\d{1,2}|[IVX]{1,4}|ONE|TWO|THREE|FOUR|FIVE|SIX|SEVEN|EIGHT|NINE|TEN|JEDNA|DVA|TŘI|ČTYŘI|PĚT)';
const ACT_ORDER = '(?:\\d{1,2}\\.|FIRST|SECOND|THIRD|FOURTH|FIFTH|(?:PRVNÍ|TŘETÍ)(?:HO)?|(?:DRUH|ČTVRT|PÁT|ŠEST|SEDM|OSM)(?:Ý|É|ÉHO))';
/** The name of an act or its end, alone on a line in capitals (#623): "ACT ONE", "END OF ACT 2", "PRVNÍ AKT", "1. DĚJSTVÍ: NÁVRAT". */
export const ACT_LINE = new RegExp(`^(?:(?:END|START|BEGINNING) OF )?ACT ${ACT_NUMBER}(?:\\s?[:–—-]\\s?.{1,40})?$|^(?:END OF|KONEC|ZAČÁTEK) (?:THE )?(?:ACT|AKTU|DĚJSTVÍ|JEDNÁNÍ|TEASERU?|COLD OPEN|TAG|PROLOGUE?|PROLOGU|EPILOGUE?|EPILOGU)$|^(?:(?:KONEC|ZAČÁTEK|END OF) )?(?:${ACT_ORDER} (?:ACT|AKTU?|DĚJSTVÍ|JEDNÁNÍ)|(?:AKTU?|DĚJSTVÍ|JEDNÁNÍ) (?:${ACT_NUMBER}\\.?|${ACT_ORDER}))(?:\\s?[:–—-]\\s?.{1,40})?$`, 'u');
/** Parts of an episode named by one word; with a line under them they may be somebody's name. */
export const ACT_WORD = /^(?:TEASER|COLD OPEN(?:ING)?|TAG|PROLOG(?:UE)?|EPILOG(?:UE)?)$/u;
