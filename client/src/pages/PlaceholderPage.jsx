import React from 'react';

export default function PlaceholderPage({ title, description }) {
  return (
    <section className="card">
      <h1 className="page-title" style={{ marginBottom: 8 }}>
        {title}
      </h1>
      <p className="form-hint">{description}</p>
    </section>
  );
}
