// WebCrypto (ECDH, HKDF, AES-GCM, HMAC) for the sealed channel must be in place before anything else.
import "./src/polyfills";
import { registerRootComponent } from "expo";
import { App } from "./src/App";

registerRootComponent(App);
