import React, { useState } from "react";
import { useFormik } from "formik";
import * as Yup from "yup";
import { motion } from "framer-motion";
import { ArrowRight, CheckCircle2 } from "lucide-react";
import api from "../../../services/api";
import { Button } from "../../../components/common/ui";
import BrandLogo from "../../../components/common/BrandLogo";
import { rise } from "../../../utils/motion";

const INPUT =
  "w-full h-11 px-4 rounded-xl bg-card border border-line-strong text-[14px] text-ink focus:outline-none focus:border-brand-700 transition-colors";
const LABEL =
  "block text-[12px] font-semibold text-ink-2 uppercase tracking-wider mb-1.5";

const requestSchema = Yup.object({
  email: Yup.string()
    .email("Please enter a valid email address")
    .required("Email is required"),
});

const resetSchema = Yup.object({
  password: Yup.string()
    .min(8, "Use at least 8 characters")
    .required("New password is required"),
  confirm: Yup.string()
    .oneOf([Yup.ref("password")], "Passwords do not match")
    .required("Please repeat the password"),
});

const Field = ({ formik, name, label, ...props }) => (
  <div>
    <label htmlFor={name} className={LABEL}>
      {label}
    </label>
    <input id={name} className={INPUT} {...formik.getFieldProps(name)} {...props} />
    {formik.touched[name] && formik.errors[name] && (
      <p className="text-[12px] text-danger mt-1 font-medium">
        {formik.errors[name]}
      </p>
    )}
  </div>
);

/**
 * With a token (from the emailed link): choose a new password.
 * Without one: ask for the email address to send the link to.
 * Used by both the admin and gateway phone accounts.
 */
export const ResetPasswordPage = ({ token, onClose }) => {
  const [error, setError] = useState("");
  const [done, setDone] = useState(null);

  const formik = useFormik({
    initialValues: token ? { password: "", confirm: "" } : { email: "" },
    validationSchema: token ? resetSchema : requestSchema,
    onSubmit: async (values) => {
      setError("");
      try {
        const res = token
          ? await api.post("/auth/reset-password", {
              token,
              password: values.password,
            })
          : await api.post("/auth/forgot-password", values);
        setDone({ message: res.message, role: res.data?.role });
      } catch (err) {
        setError(
          err.errors?.[0] ||
            err.message ||
            "Something went wrong. Please try again.",
        );
      }
    },
  });

  const isPhoneAccount = done?.role === "mobile_user";

  return (
    <div className="flex min-h-dvh items-center justify-center bg-canvas p-4 sm:p-6">
      <motion.div
        variants={rise}
        initial="hidden"
        animate="visible"
        className="w-full max-w-md"
      >
        <div className="rounded-[28px] bg-panel border border-line shadow-lift p-6 sm:p-8">
          <div className="text-center mb-8">
            <div className="flex justify-center mb-4">
              <BrandLogo size={56} />
            </div>
            <h1 className="text-2xl font-bold text-ink tracking-tight">
              {token ? "Choose a new password" : "Reset your password"}
            </h1>
            {!done && (
              <p className="text-[13px] text-muted mt-1">
                {token
                  ? "This signs out every device, including the gateway phone."
                  : "Enter the account email and we will send a reset link."}
              </p>
            )}
          </div>

          {done ? (
            <div className="text-center space-y-4" role="status">
              <CheckCircle2 className="w-10 h-10 text-brand-700 mx-auto" />
              <p className="text-[14px] text-ink">
                {isPhoneAccount
                  ? "Password changed. Now sign in again in the SMS Gateway app on the phone so uploads can resume."
                  : done.message}
              </p>
            </div>
          ) : (
            <form onSubmit={formik.handleSubmit} className="space-y-4" noValidate>
              {token ? (
                <>
                  <Field
                    formik={formik}
                    name="password"
                    label="New password"
                    type="password"
                    autoComplete="new-password"
                  />
                  <Field
                    formik={formik}
                    name="confirm"
                    label="Repeat password"
                    type="password"
                    autoComplete="new-password"
                  />
                </>
              ) : (
                <Field
                  formik={formik}
                  name="email"
                  label="Account email"
                  type="email"
                  autoComplete="email"
                />
              )}
              {error && (
                <p role="alert" className="text-[13px] text-danger font-medium">
                  {error}
                </p>
              )}
              <Button
                type="submit"
                size="lg"
                disabled={formik.isSubmitting}
                className="w-full mt-2"
              >
                <span>
                  {formik.isSubmitting
                    ? "Please wait..."
                    : token
                      ? "Change password"
                      : "Send reset link"}
                </span>
                <ArrowRight className="w-4 h-4" />
              </Button>
            </form>
          )}

          {!isPhoneAccount && (
            <button
              type="button"
              onClick={() => onClose(Boolean(token && done))}
              className="block mx-auto mt-6 text-[13px] font-medium text-brand-700 hover:underline cursor-pointer"
            >
              Back to sign in
            </button>
          )}
        </div>
      </motion.div>
    </div>
  );
};

export default ResetPasswordPage;
