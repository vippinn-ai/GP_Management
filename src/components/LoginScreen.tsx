import { brand } from "../brand";
import { type FormEvent } from "react";
import brandLogo from "../../Branding/wordmark.png";

export function LoginScreen(props: {
  loginUsername: string;
  loginPassword: string;
  loginError: string;
  onUsernameChange: (value: string) => void;
  onPasswordChange: (value: string) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
}) {
  return (
    <main className="staff-login">
      <section className="staff-identity">
        <img src={brandLogo} alt={brand.name} />
        <h1>Every shift.<br />Perfectly in play.</h1>
        <p>{brand.name}<br />Tables, orders, billing and stock in one place.</p>
        <p>{brand.address}</p>
      </section>
      <section className="staff-access">
        <h2>Welcome back</h2>
        <p>Sign in with your assigned staff account.</p>
        <form onSubmit={props.onSubmit}>
          <label>Username<input autoComplete="username" value={props.loginUsername} onChange={e => props.onUsernameChange(e.target.value)} /></label>
          <label>Password<input type="password" autoComplete="current-password" value={props.loginPassword} onChange={e => props.onPasswordChange(e.target.value)} /></label>
          {props.loginError && <div role="alert" className="error-text">{props.loginError}</div>}
          <button className="primary-button" type="submit">Sign In</button>
        </form>
        <a href={`mailto:${brand.contacts.Support}`}>Need help? Contact support</a>
        <a href={`https://${brand.website}`} target="_blank" rel="noopener noreferrer">Visit our website ↗</a>
      </section>
    </main>
  );
}
