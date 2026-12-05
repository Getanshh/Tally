/**
 * React Native has no WebCrypto. react-native-quick-crypto provides `crypto.subtle` (native code),
 * which packages/crypto uses for pairing and sealed calls.
 * VERIFY-ON-DEVICE (M1): ECDH P-256 deriveBits, HKDF, AES-GCM, HMAC and JWK import/export work and
 * match the agent's Node implementation (pair a phone with a real agent).
 */
import { install } from "react-native-quick-crypto";

install();
