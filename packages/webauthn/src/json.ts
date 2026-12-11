// Passkey requests and answers in WebAuthn's JSON form (binary as base64url), as the page script
// hands them on and gets them back: the shapes of PublicKeyCredential's parseRequestOptionsFromJSON,
// parseCreationOptionsFromJSON and toJSON(). Anything a page sends is checked here before use.

export interface CredentialDescriptorJSON {
  id: string;
  type: string;
  transports?: string[];
}

export interface RequestOptionsJSON {
  challenge: string;
  rpId?: string;
  allowCredentials?: CredentialDescriptorJSON[];
  userVerification?: string;
  timeout?: number;
}

export interface CreationOptionsJSON {
  rp: { id?: string; name: string };
  user: { id: string; name: string; displayName: string };
  challenge: string;
  pubKeyCredParams: { type: string; alg: number }[];
  excludeCredentials?: CredentialDescriptorJSON[];
  authenticatorSelection?: {
    authenticatorAttachment?: string;
    residentKey?: string;
    requireResidentKey?: boolean;
    userVerification?: string;
  };
  timeout?: number;
  /** Only `credProps` is answered. */
  extensions?: { credProps?: boolean };
}

export interface AssertionJSON {
  id: string;
  rawId: string;
  type: "public-key";
  authenticatorAttachment: "platform";
  response: { clientDataJSON: string; authenticatorData: string; signature: string; userHandle?: string };
  clientExtensionResults: Record<string, never>;
}

export interface RegistrationJSON {
  id: string;
  rawId: string;
  type: "public-key";
  authenticatorAttachment: "platform";
  response: {
    clientDataJSON: string;
    attestationObject: string;
    authenticatorData: string;
    transports: string[];
    publicKey: string;
    publicKeyAlgorithm: number;
  };
  clientExtensionResults: { credProps?: { rk: boolean } };
}

const isString = (value: unknown): value is string => typeof value === "string";
const isBase64Url = (value: unknown): value is string => isString(value) && /^[A-Za-z0-9_-]*$/.test(value);

function descriptors(value: unknown): CredentialDescriptorJSON[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) throw new TypeError("not a list of passkeys");
  return value.map((item) => {
    const { id, type, transports } = (item ?? {}) as Record<string, unknown>;
    if (!isBase64Url(id) || !isString(type)) throw new TypeError("not a passkey descriptor");
    return {
      id,
      type,
      ...(Array.isArray(transports) ? { transports: transports.filter(isString) } : {}),
    };
  });
}

function timeout(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
}

/** A sign-in request as the page sent it, checked. Throws a TypeError for anything malformed. */
export function requestOptions(value: unknown): RequestOptionsJSON {
  const raw = (value ?? {}) as Record<string, unknown>;
  if (!isBase64Url(raw.challenge)) throw new TypeError("no challenge");
  if (raw.rpId !== undefined && !isString(raw.rpId)) throw new TypeError("not a site");
  const allow = descriptors(raw.allowCredentials);
  const ms = timeout(raw.timeout);
  return {
    challenge: raw.challenge,
    ...(isString(raw.rpId) ? { rpId: raw.rpId } : {}),
    ...(allow ? { allowCredentials: allow } : {}),
    ...(isString(raw.userVerification) ? { userVerification: raw.userVerification } : {}),
    ...(ms !== undefined ? { timeout: ms } : {}),
  };
}

/** A request to save a new passkey as the page sent it, checked. Throws a TypeError for anything malformed. */
export function creationOptions(value: unknown): CreationOptionsJSON {
  const raw = (value ?? {}) as Record<string, unknown>;
  const rp = (raw.rp ?? {}) as Record<string, unknown>;
  const user = (raw.user ?? {}) as Record<string, unknown>;
  if (!isBase64Url(raw.challenge)) throw new TypeError("no challenge");
  if (!isString(rp.name) || (rp.id !== undefined && !isString(rp.id))) throw new TypeError("not a site");
  if (!isBase64Url(user.id) || !isString(user.name) || !isString(user.displayName)) throw new TypeError("no user");
  if (!Array.isArray(raw.pubKeyCredParams)) throw new TypeError("no algorithms");
  const params = raw.pubKeyCredParams.map((item) => {
    const { type, alg } = (item ?? {}) as Record<string, unknown>;
    if (!isString(type) || typeof alg !== "number") throw new TypeError("not an algorithm");
    return { type, alg };
  });
  const exclude = descriptors(raw.excludeCredentials);
  const selection = (raw.authenticatorSelection ?? {}) as Record<string, unknown>;
  const ms = timeout(raw.timeout);
  const credProps = (raw.extensions as Record<string, unknown> | undefined)?.credProps === true;
  return {
    rp: { name: rp.name, ...(isString(rp.id) ? { id: rp.id } : {}) },
    user: { id: user.id, name: user.name, displayName: user.displayName },
    challenge: raw.challenge,
    pubKeyCredParams: params,
    ...(exclude ? { excludeCredentials: exclude } : {}),
    authenticatorSelection: {
      ...(isString(selection.authenticatorAttachment)
        ? { authenticatorAttachment: selection.authenticatorAttachment }
        : {}),
      ...(isString(selection.residentKey) ? { residentKey: selection.residentKey } : {}),
      ...(typeof selection.requireResidentKey === "boolean"
        ? { requireResidentKey: selection.requireResidentKey }
        : {}),
      ...(isString(selection.userVerification) ? { userVerification: selection.userVerification } : {}),
    },
    ...(ms !== undefined ? { timeout: ms } : {}),
    ...(credProps ? { extensions: { credProps: true } } : {}),
  };
}
