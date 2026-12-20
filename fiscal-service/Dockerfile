FROM mcr.microsoft.com/dotnet/sdk:8.0-alpine AS build
WORKDIR /src
COPY Horus.FiscalService.csproj ./
RUN dotnet restore
COPY Program.cs ./
RUN dotnet publish -c Release -o /app --no-restore

FROM mcr.microsoft.com/dotnet/aspnet:8.0-alpine
WORKDIR /app
COPY --from=build /app ./
RUN mkdir -p /app/data && chown -R $APP_UID:$APP_GID /app/data
ENV ASPNETCORE_URLS=http://+:8080 \
    FISCAL_DATA_DIR=/app/data \
    DOTNET_EnableDiagnostics=0
VOLUME ["/app/data"]
EXPOSE 8080
USER $APP_UID
ENTRYPOINT ["dotnet", "Horus.FiscalService.dll"]
