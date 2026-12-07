/** What a goal's words about a login can be without being a credential, and which addresses register rather than sign in (addons/assistant/act/goal-login.ts). Pure. */

/**
 * Words that follow a label without being its value: filler ("your password"), a noun phrase about the label
 * ("password length", "username rules"), a state ("is empty", "is required") or a pronoun ("email me").
 */
export const NOT_A_VALUE = new Set(
  (
    'and or then to the a an my your our their his her its is are for of in on into with field fields box input that it as if please when from ' +
    'me you us this these those what whether how which who whose not no be been was were will would should can could may might must do does did has have had ' +
    'less more minimum maximum min max length lengths limit limits policy policies rule rules requirement requirements required require requires ' +
    'strength format formats empty blank wrong invalid incorrect missing reset change changes changed changing forgot forgotten expire expires expired expiry ' +
    'hint hints visible hidden shown show shows strong weak complexity character characters chars char error errors validation message messages saved save ' +
    'manager autofill type types placeholder label labels text need needs also only so by at than too used using use set setting settings'
  ).split(' '),
);

const USER = '(?:user[\\s_-]?name|user[\\s_-]?id|login[\\s_-]?name|e-?mail(?:\\s+address)?)';
const PASSWORD = '(?:password|passcode)';
/** A label, an optional ":" "=" or "is", then the value token (quotes stripped). */
const after = (label: string): string => `\\b${label}\\b\\s*(?:[:=]|\\bis\\b)?\\s*["'“‘\`]?([^\\s"'”’\`,;]+)`;
/** What can sit between the two halves of a pair: "and", "with", a comma, "its", "the". */
const JOIN = '["\'”’`]?[\\s,;]*(?:(?:and|with|then|plus|&)\\s+)?(?:(?:the|its|his|her|my|a)\\s+)?';
const USER_THEN_PASSWORD = new RegExp(`${after(USER)}${JOIN}${after(PASSWORD)}`, 'gi');
const PASSWORD_THEN_USER = new RegExp(`${after(PASSWORD)}${JOIN}${after(USER)}`, 'gi');

const isValue = (value: string | undefined): boolean => {
  const v = (value ?? '').trim().toLowerCase().replace(/[.!?:]+$/, '');
  return v.length > 0 && !NOT_A_VALUE.has(v);
};

/** Whether `goal` holds a username (or email) value and a password value side by side, either order ("username demo and password demo", "username: tiamat, password: hunter2"); naming or describing the fields is not giving a login. */
export function hasCredentialPair(goal: string): boolean {
  for (const re of [USER_THEN_PASSWORD, PASSWORD_THEN_USER]) {
    for (const m of goal.matchAll(new RegExp(re.source, re.flags))) {
      if (isValue(m[1]) && isValue(m[2])) return true;
    }
  }
  return false;
}

/** Whether the address is a registration page ("/signup", "/register", "/join", "/create-account"), which is never a login. */
export function isSignupAddress(url: string | undefined): boolean {
  try {
    return /(?:^|[/_-])(?:sign[-_]?up|register|registration|join|create[-_]?account|new[-_]?account)(?:$|[/_.?-])/i.test(new URL(url ?? '').pathname);
  } catch {
    return false;
  }
}

