function transform(input) {
  const now = input.body.current_condition[0];
  return {
    temp_c: Number(now.temp_C),
    feels_like_c: Number(now.FeelsLikeC),
    conditions: now.weatherDesc[0].value,
    forecast: input.body.weather.map((d) => ({ date: d.date, max_c: Number(d.maxtempC), min_c: Number(d.mintempC) })),
  };
}
